/**
 * The test phone's browser code, served as /phone.js. Plain script: no framework, no HTML from
 * strings (every value is written with textContent).
 *
 * It is a voice transport in miniature and keeps the brain's contract (src/http/brain/app.ts):
 * it reports what was really played after every turn, before the next input; an interrupted
 * turn is reported as the words that had been played; and a turn's actions (hang up, transfer,
 * keypad) run only after its speech has been played.
 *
 * Cutting in: the voice stops the moment the caller makes a sound, and is held. A noise or a
 * backchannel ("mm-hm" before the last sentence) lets it go on; anything else is sent at once with
 * the words that had been played, and cuts the brain's turn if it is still running. The brain's
 * `expect` hint makes the phone wait longer before it ends a turn that dictates something.
 */
export const PHONE_JS = `"use strict";
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var el = function (tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = String(text);
    return n;
  };
  var api = function (path, body, type) {
    return fetch(path, {
      method: "POST",
      headers: { "content-type": type || "application/json" },
      body: type ? body : JSON.stringify(body || {})
    });
  };

  var cfg = null;
  var call = null; // the live call, or null
  var mark = { speechEnd: 0 };

  // ---- state shown to the person ----------------------------------------------------------
  var LABEL = {
    idle: "Ready", dialing: "Calling", listening: "Listening", hearing: "Hearing you",
    thinking: "Thinking", speaking: "Speaking", transfer: "Transferring", ended: "Call ended"
  };
  function setState(s) {
    document.body.dataset.state = s;
    $("state").textContent = LABEL[s] || s;
    var live = !(s === "idle" || s === "ended" || s === "dialing");
    $("hang").disabled = !call;
    $("mute").disabled = !call || !mic.on;
    $("words").disabled = !live; $("send").disabled = !live;
    document.querySelectorAll("[data-key]").forEach(function (b) { b.disabled = !live; });
    $("orbtext").textContent = s === "idle" ? "Call" : s === "ended" ? "Call again" :
      s === "speaking" ? "Tap to cut in" : LABEL[s] || "";
    $("orb").setAttribute("aria-label", s === "idle" || s === "ended" ? "Start the call" :
      s === "speaking" ? "Interrupt" : LABEL[s] || s);
    $("withheld").disabled = !!call;
  }
  function say(text) { $("live").textContent = text; }
  function line(role, text, note) {
    var log = $("log");
    var first = log.querySelector(".empty"); if (first) first.remove();
    var li = el("li", "turn " + role);
    li.appendChild(el("span", "who", role === "caller" ? "You" : role === "ai" ? "Receptionist" : ""));
    var p = el("p", "", text); li.appendChild(p);
    if (note) li.appendChild(el("small", "note", note));
    log.appendChild(li); log.scrollTop = log.scrollHeight;
    return { li: li, p: p };
  }
  setInterval(function () {
    if (!call) return;
    var s = Math.floor((Date.now() - call.began) / 1000);
    $("timer").textContent = String(Math.floor(s / 60)).padStart(2, "0") + ":" + String(s % 60).padStart(2, "0");
  }, 500);

  // ---- the voice: sentences are fetched ahead and played in order ---------------------------
  var out = { ctx: null, gain: null, meter: null };
  function audio() {
    if (!out.ctx) {
      out.ctx = new AudioContext();
      out.gain = out.ctx.createGain();
      out.meter = out.ctx.createAnalyser(); out.meter.fftSize = 256;
      out.gain.connect(out.meter); out.meter.connect(out.ctx.destination);
    }
    return out.ctx;
  }
  function localVoice() {
    if (!window.speechSynthesis) return null;
    var all = speechSynthesis.getVoices().filter(function (v) { return v.localService && /^en/i.test(v.lang); });
    return all.find(function (v) { return /premium|enhanced/i.test(v.name); }) ||
      all.find(function (v) { return /samantha|ava|zoe/i.test(v.name); }) || all[0] || null;
  }
  /** How long a word takes to say, roughly: digits and capitals are read one by one. */
  function weight(word) {
    var w = 1; for (var i = 0; i < word.length; i++) w += /[0-9]/.test(word[i]) ? 4 : 1; return w;
  }
  /** The first words of the text that fill this part of its sound; the last one only at the end. */
  function wordsIn(text, part) {
    var words = text.split(/\\s+/).filter(Boolean); if (part >= 1) return words.join(" ");
    var total = words.reduce(function (a, w) { return a + weight(w); }, 0); var sum = 0; var heard = [];
    for (var i = 0; i < words.length - 1; i++) { sum += weight(words[i]); if (sum > total * part) break; heard.push(words[i]); }
    return heard.join(" ");
  }
  function Playback(turn) {
    this.turn = turn; this.items = []; this.at = 0; this.busy = false; this.stopped = false; this.held = false;
    this.closed = false; this.node = null; this.done = null;
    var self = this;
    this.finished = new Promise(function (r) { self.done = r; });
  }
  Playback.prototype.add = function (text) {
    if (this.stopped) return;
    var item = { text: text, buffer: null };
    if (cfg.voice) {
      item.buffer = api("/api/speak", { text: text }).then(function (r) {
        if (!r.ok) throw new Error("voice");
        return r.arrayBuffer();
      }).then(function (b) { return audio().decodeAudioData(b); }).catch(function () { return null; });
    }
    this.items.push(item); this.pump();
  };
  Playback.prototype.close = function () { this.closed = true; this.pump(); };
  Playback.prototype.pump = function () {
    var self = this;
    if (this.busy || this.stopped || this.held) return;
    if (this.at >= this.items.length) { if (this.closed) this.done({ interrupted: false }); return; }
    this.busy = true; this.node = null; this.synth = false;
    var item = this.items[this.at];
    var next = function () { self.busy = false; self.at++; self.pump(); };
    var started = function (seconds) {
      item.started = performance.now(); item.from = out.ctx ? out.ctx.currentTime : 0; item.seconds = seconds;
      setState("speaking"); say(item.text);
      if (mark.speechEnd) {
        $("lat").textContent = ((performance.now() - mark.speechEnd) / 1000).toFixed(1) + " s";
        mark.speechEnd = 0;
      }
    };
    Promise.resolve(item.buffer).then(function (buffer) {
      if (self.stopped) return;
      if (self.held) { self.busy = false; return; }
      if (buffer) {
        var node = audio().createBufferSource();
        node.buffer = buffer; node.connect(out.gain); node.onended = function () { if (!self.stopped) next(); };
        self.node = node; started(buffer.duration); node.start();
        return;
      }
      var voice = localVoice();
      self.synth = true;
      if (!voice) { started(0); setTimeout(next, Math.min(2500, 300 + item.text.length * 25)); return; }
      var u = new SpeechSynthesisUtterance(item.text);
      u.voice = voice; u.rate = 1.05;
      u.onstart = function () { started(item.text.length / 15); };
      u.onend = u.onerror = function () { if (!self.stopped) next(); };
      speechSynthesis.speak(u);
    });
  };
  /** Waits without a sound; false when this voice cannot be held. The audio clock stops with it. */
  Playback.prototype.hold = function () {
    if (this.stopped || !cfg.voice || (this.busy && this.synth)) return false;
    this.held = true; audio().suspend(); return true;
  };
  Playback.prototype.go = function () {
    if (!this.held) return;
    this.held = false; audio().resume();
    if (this.busy && this.items[this.at]) setState("speaking");
    this.pump();
  };
  /** Whether the sentence being said is the last one of a finished turn. */
  Playback.prototype.last = function () { return this.closed && this.at >= this.items.length - 1; };
  /** Stops now; answers the words that had been played. */
  Playback.prototype.stop = function () {
    if (this.stopped) return "";
    this.stopped = true;
    var heard = this.items.slice(0, this.at).map(function (i) { return i.text; });
    var current = this.items[this.at];
    if (current && current.started && current.seconds) {
      var sound = this.node && out.ctx ? out.ctx.currentTime - current.from : (performance.now() - current.started) / 1000;
      heard.push(wordsIn(current.text, Math.max(0, Math.min(1, sound / current.seconds))));
    }
    if (this.held) { this.held = false; audio().resume(); }
    try { if (this.node) { this.node.onended = null; this.node.stop(); } } catch (e) { /* already over */ }
    if (window.speechSynthesis) speechSynthesis.cancel();
    this.done({ interrupted: true });
    return heard.filter(Boolean).join(" ");
  };

  // ---- one turn of the receptionist -------------------------------------------------------
  function readLines(response, onLine) {
    var reader = response.body.getReader(); var decoder = new TextDecoder(); var rest = "";
    function step() {
      return reader.read().then(function (r) {
        rest += r.done ? decoder.decode() : decoder.decode(r.value, { stream: true });
        var parts = rest.split("\\n"); rest = parts.pop();
        parts.forEach(function (p) { if (p) onLine(JSON.parse(p)); });
        if (!r.done) return step();
        if (rest) onLine(JSON.parse(rest));
      });
    }
    return step();
  }
  function newTurn(c) {
    var turn = { id: null, texts: [], actions: [], row: null, open: true, dead: false, expect: "open" };
    c.turn = turn; c.expect = "open";
    return turn;
  }
  function takeTurn(response, c, turn) {
    if (!response.ok) {
      turn.open = false;
      return response.json().catch(function () { return {}; }).then(function (b) {
        if (call !== c || c.turn !== turn) return; // an older turn the caller has moved on from
        line("note", "The brain answered " + response.status + (b.code ? " (" + b.code + ")" : "") + ".");
        if (response.status === 404 || response.status === 410 || response.status === 502) finish(c, null);
        else listen();
      });
    }
    var play = new Playback(turn);
    if (c.turn === turn) c.play = play;
    return readLines(response, function (e) {
      if (e.type === "call") { c.id = e.call_id; return; }
      if (e.type === "say") {
        if (c.turn !== turn || turn.dead) return; // cut in on: what is left of it is not said
        turn.id = e.turn_id; turn.texts.push(e.text);
        if (!turn.row) turn.row = line("ai", e.text); else turn.row.p.textContent += " " + e.text;
        $("log").scrollTop = $("log").scrollHeight;
        play.add(e.text);
      } else if (e.type === "action") { turn.actions.push(e.action); }
      else if (e.type === "turn_end") {
        turn.id = e.turn_id || turn.id; turn.expect = e.expect || "open";
        if (turn.row && e.metrics) {
          var m = e.metrics; var bits = [];
          if (m.first_sentence_ms !== null && m.llm_calls > 0) bits.push("first words " + (m.first_sentence_ms / 1000).toFixed(1) + " s");
          if (m.llm_calls === 0) bits.push("said by code, no model");
          if (m.tool_ms > 0) bits.push("tools " + Math.round(m.tool_ms) + " ms");
          turn.row.li.appendChild(el("small", "note", bits.join(" · ")));
        }
        setTimeout(refresh, 250);
      } else if (e.type === "error") { line("note", "The turn failed on the brain's side."); }
    }).catch(function () { if (c.turn === turn) line("note", "The line to the brain dropped."); }).then(function () {
      turn.open = false;
      play.close();
      return play.finished;
    }).then(function (r) {
      if (call !== c) return;
      if (r.interrupted || c.turn !== turn) {
        // A hang-up or transfer the brain still sent stands: it had decided before the cut.
        return turn.actions.some(function (a) { return a.kind !== "collect_dtmf"; }) ? act(c, turn) : undefined;
      }
      if (!r.interrupted && turn.id && turn.texts.length) {
        c.reported = api("/api/calls/" + c.id + "/spoken", {
          turn_id: turn.id, text: turn.texts.join(" "), was_interrupted: false
        }).catch(function () {});
      }
      c.play = null; c.expect = turn.expect;
      return Promise.resolve(c.reported).then(function () { return act(c, turn); });
    });
  }
  function act(c, turn) {
    var kinds = turn.actions.map(function (a) { return a.kind; });
    if (kinds.indexOf("hangup") >= 0) return end(c, "assistant_hangup");
    if (kinds.indexOf("voicemail") >= 0) { line("note", "The call goes to voicemail."); return end(c, "voicemail"); }
    if (kinds.indexOf("transfer") >= 0) {
      $("transfer").hidden = false; setState("transfer"); say("Choose what happens to the transfer.");
      return;
    }
    if (kinds.indexOf("collect_dtmf") >= 0) { showPad(true); $("keys").classList.add("asked"); }
    if (call === c) listen();
  }

  // ---- what the caller does ---------------------------------------------------------------
  var queue = Promise.resolve();
  function input(body, shown) {
    var c = call; if (!c) return;
    if (c.play) interrupt();
    if (shown) line("caller", shown);
    stopSilence(); setState("thinking"); say("");
    $("keys").classList.remove("asked");
    // Not behind the turn still being produced: the new words cut it. Only behind the last report,
    // and a moment behind the last input, so the brain takes them in the order they were said.
    queue = queue.then(function () {
      if (call !== c || !c.id) return;
      return Promise.resolve(c.reported).then(function () {
        var sent = Object.assign({}, body);
        if (c.cut) { sent.spoken = c.cut; c.cut = null; }
        if (c.turn && c.turn.open) sent.interrupt = true;
        var turn = newTurn(c);
        post(c, sent).then(function (r) { return takeTurn(r, c, turn); }).catch(function () {
          if (call !== c || c.turn !== turn) return;
          line("note", "The line to the brain dropped."); listen();
        });
        return wait(150);
      });
    }).catch(function () {});
  }
  function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  /** One input; a turn that was still finishing (409) is cut and the input sent once more. */
  function post(c, sent) {
    var path = "/api/calls/" + c.id + "/input";
    return api(path, sent).then(function (r) {
      if (r.status !== 409) return r;
      return wait(250).then(function () { return api(path, Object.assign({}, sent, { interrupt: true })); });
    });
  }
  /** The caller cut in: what had been played is reported with the next input. */
  function interrupt() {
    var c = call; if (!c || !c.play || !c.turn) return;
    var play = c.play; var turn = c.turn;
    var heard = play.stop(); turn.dead = true;
    if (turn.id && turn.texts.length) {
      c.cut = { turn_id: turn.id, text: heard, was_interrupted: true };
      if (turn.row) turn.row.li.classList.add("cut");
    }
    c.play = null;
    listen();
  }
  function start() {
    if (call) return;
    audio().resume();
    var c = { id: null, began: Date.now(), reported: null, cut: null, play: null, turn: null, expect: "open" };
    call = c; queue = Promise.resolve();
    $("log").textContent = ""; $("record").textContent = ""; $("urgent").hidden = true;
    $("record").appendChild(el("p", "empty", "Nothing recorded yet."));
    $("lat").textContent = "-"; $("transfer").hidden = true;
    setState("dialing"); say("Connecting");
    mic.open().then(function () {
      setState("dialing");
      return api("/api/calls", { withheld: $("withheld").checked });
    }).then(function (r) { return takeTurn(r, c, newTurn(c)); })
      .catch(function () { line("note", "The call could not be placed."); finish(c, null); });
  }
  function end(c, reason) {
    if (!c || c.ending) return;
    c.ending = true; stopSilence();
    // Hung up mid-sentence: what had been played is the last thing the caller heard.
    if (c.play && c.turn) {
      var heard = c.play.stop(); c.play = null;
      if (c.turn.id) c.cut = { turn_id: c.turn.id, text: heard, was_interrupted: true };
    }
    if (c.cut && c.id) { api("/api/calls/" + c.id + "/spoken", c.cut).catch(function () {}); c.cut = null; }
    var done = c.id ? api("/api/calls/" + c.id + "/end", { reason: reason }).then(function (r) { return r.ok ? r.json() : null; }) : Promise.resolve(null);
    return done.catch(function () { return null; }).then(function (s) { finish(c, s); });
  }
  function finish(c, summary) {
    if (call !== c) return;
    call = null; last = c.id; mic.close(); $("transfer").hidden = true; showPad(false);
    setState("ended");
    say("Call ended.");
    if (summary) line("note", "Call ended: " + summary.end_reason.replace(/_/g, " ") + " · " + summary.turn_count + " turns");
    setTimeout(refresh, 300);
  }
  function listen() {
    if (!call) return;
    setState("listening");
    say(mic.on && !mic.muted ? "Go ahead, I'm listening." : "Type what the caller says.");
    startSilence();
  }
  var silenceTimer = null;
  function stopSilence() { clearTimeout(silenceTimer); silenceTimer = null; }
  function startSilence() {
    stopSilence();
    if (!mic.on || mic.muted) return; // a typing tester is not a silent caller
    // Somebody looking up a number or an address is not a silent caller.
    var patience = PAUSE[call.expect] ? 20000 : 12000;
    silenceTimer = setTimeout(function () { if (call && !mic.talking) input({ kind: "silence" }, null); }, patience);
  }

  // ---- the microphone: 16 kHz frames, an adaptive level gate, one clip per utterance ---------
  var mic = { on: false, muted: false, talking: false, level: 0, stream: null, ctx: null };
  var FRAME = 0.032;
  // Seconds of quiet that end the caller's turn: longer while something is dictated.
  var QUIET = 0.7;
  var PAUSE = { digits: 1.6, spelled: 1.8, address: 1.5, name: 1.0 };
  mic.open = function () {
    if (!cfg.voice || !navigator.mediaDevices) return Promise.resolve();
    return navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 }
    }).then(function (stream) {
      mic.stream = stream;
      mic.ctx = new AudioContext({ sampleRate: 16000 });
      return mic.ctx.audioWorklet.addModule("/capture.js").then(function () {
        var source = mic.ctx.createMediaStreamSource(stream);
        var node = new AudioWorkletNode(mic.ctx, "capture");
        source.connect(node); node.port.onmessage = function (e) { frame(e.data); };
        mic.on = true; mic.muted = false; reset();
      });
    }).catch(function () {
      line("note", "No microphone: type what the caller says instead.");
      mic.close();
    });
  };
  mic.close = function () {
    mic.on = false; mic.talking = false; mic.level = 0;
    if (mic.stream) mic.stream.getTracks().forEach(function (t) { t.stop(); });
    if (mic.ctx) mic.ctx.close();
    mic.stream = null; mic.ctx = null;
    $("mute").textContent = "Mute"; $("mute").setAttribute("aria-pressed", "false");
  };
  var g; // gate
  function reset() { g = { noise: 0.004, loud: 0, quiet: 0, pre: [], clip: [], voiced: 0 }; mic.talking = false; }
  function frame(data) {
    if (!mic.on || mic.muted || !call) return;
    var sum = 0; for (var i = 0; i < data.length; i++) sum += data[i] * data[i];
    var rms = Math.sqrt(sum / data.length); mic.level = rms;
    var speaking = !!call.play;
    var gate = Math.max(speaking ? 0.03 : 0.012, g.noise * (speaking ? 6 : 3.2));
    var loud = rms > gate;
    if (!mic.talking) {
      if (!loud && !speaking) g.noise = g.noise * 0.95 + rms * 0.05;
      g.pre.push(data); if (g.pre.length > 12) g.pre.shift();
      g.loud = loud ? g.loud + 1 : Math.max(0, g.loud - 1);
      if (g.loud >= (speaking ? 9 : 4)) {
        mic.talking = true; g.clip = g.pre.slice(); g.pre = []; g.quiet = 0; g.voiced = g.loud;
        stopSilence();
        // Stop talking at once; what the sound was decides whether to go on. An older voice
        // that cannot be held is cut straight away.
        if (speaking && !call.play.hold()) interrupt();
        if (document.body.dataset.state === "listening") { setState("hearing"); say("Listening to you"); }
      }
      return;
    }
    g.clip.push(data);
    if (loud) { g.quiet = 0; g.voiced++; } else g.quiet++;
    var quiet = call.play ? QUIET : PAUSE[call.expect] || QUIET;
    if (g.quiet * FRAME >= quiet || g.clip.length * FRAME > 25) {
      var clip = g.clip; var voiced = g.voiced; var noise = g.noise;
      reset(); g.noise = noise;
      mark.speechEnd = performance.now() - quiet * 1000;
      if (voiced * FRAME < 0.2) {
        if (call.play) call.play.go(); else if (document.body.dataset.state === "hearing") listen();
        return;
      }
      hear(clip);
    }
  }
  function wav(frames) {
    var n = frames.reduce(function (a, f) { return a + f.length; }, 0);
    var b = new ArrayBuffer(44 + n * 2); var v = new DataView(b);
    var w = function (o, s) { for (var i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    w(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); w(8, "WAVEfmt "); v.setUint32(16, 16, true);
    v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, 16000, true);
    v.setUint32(28, 32000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    w(36, "data"); v.setUint32(40, n * 2, true);
    var o = 44;
    frames.forEach(function (f) { for (var i = 0; i < f.length; i++, o += 2) { var s = Math.max(-1, Math.min(1, f[i])); v.setInt16(o, s < 0 ? s * 32768 : s * 32767, true); } });
    return b;
  }
  function backchannel(text) {
    var words = text.toLowerCase().replace(/[^a-z]+/g, " ").trim().split(" ");
    if (/^uh( uh)?$/.test(words.join(" ")) || text.indexOf("?") >= 0) return false;
    return words.length <= 4 && words.every(function (w) { return cfg.backchannels.indexOf(w) >= 0; });
  }
  function hear(frames) {
    var c = call; if (!c) return;
    if (!c.play) { setState("thinking"); say(""); }
    api("/api/hear", wav(frames), "audio/wav").then(function (r) { return r.ok ? r.json() : { text: "" }; })
      .catch(function () { return { text: "" }; })
      .then(function (r) {
        if (call !== c) return;
        var text = (r.text || "").trim();
        // Nothing said, or only "mm-hm" while there is more to come: the voice goes on.
        if (c.play && (!text || (backchannel(text) && !c.play.last()))) { mark.speechEnd = 0; c.play.go(); return; }
        if (!text) { mark.speechEnd = 0; if (!c.turn || !c.turn.open) listen(); return; }
        input({ kind: "speech", text: text.slice(0, 2000) }, text);
      });
  }

  // ---- what the call put on the record -----------------------------------------------------
  var last = null;
  var TOOL = {
    get_business_info: "Looked up a business fact", check_service_area: "Checked the service area", save_caller_details: "Took contact details",
    create_lead: "Opened a lead", find_appointment_slots: "Checked the calendar",
    book_appointment: "Booked a visit", get_my_appointments: "Asked about appointments",
    reschedule_appointment: "Move request", cancel_appointment: "Cancel request",
    search_products: "Searched the catalogue", get_product_quote: "Quoted a price", record_request: "Took a message for the team",
    request_product_hold: "Asked to hold products", request_confirmation_message: "Confirmation message", evaluate_offer: "Considered an offer", request_callback: "Took a callback",
    transfer_to_human: "Started a transfer", report_urgent_situation: "Raised an emergency", end_call: "Ended the call"
  };
  function when(iso) {
    var opt = { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" };
    if (cfg.timezone) opt.timeZone = cfg.timezone;
    return new Intl.DateTimeFormat("en-CA", opt).format(new Date(iso));
  }
  function group(box, title) { var s = el("div", "rec"); s.appendChild(el("p", "rec-t", title)); box.appendChild(s); return s; }
  function fact(box, label, value, verified) {
    if (value === null || value === undefined || value === "") return;
    var r = el("p", "fact"); r.appendChild(el("span", "", label)); r.appendChild(el("b", "", value));
    if (verified !== undefined) r.appendChild(el("i", verified ? "ok" : "wait", verified ? "confirmed" : "not confirmed"));
    box.appendChild(r);
  }
  function refresh() {
    var id = call ? call.id : last; if (!id) return;
    fetch("/api/calls/" + id + "/record").then(function (r) { return r.ok ? r.json() : null; }).then(function (d) {
      if (!d) return;
      var box = el("div");
      $("urgent").hidden = !d.urgent;
      if (d.contact) {
        var c = group(box, "Caller");
        fact(c, "Name", d.contact.full_name, d.contact.name_verified);
        fact(c, "Phone", d.contact.phone_e164, d.contact.phone_verified);
        fact(c, "Email", d.contact.email, d.contact.email ? d.contact.email_verified : undefined);
      }
      d.leads.forEach(function (l) {
        var s = group(box, "Lead · " + l.kind.replace(/_/g, " "));
        fact(s, "Job", l.job_type); fact(s, "Where", l.location_text); fact(s, "When", l.timing_text);
        fact(s, "Budget", l.budget_text); fact(s, "Details", l.details);
      });
      d.appointments.forEach(function (a) {
        var s = group(box, "Appointment"); s.classList.add("good");
        fact(s, a.status, when(a.starts_at)); fact(s, "For", a.purpose);
      });
      d.product_requests.forEach(function (p) {
        var s = group(box, "Product request"); fact(s, p.kind.replace(/_/g, " "), p.quantity + " × " + p.product_name);
      });
      if (d.tasks.length) {
        var t = group(box, "For the team");
        d.tasks.forEach(function (x) { fact(t, x.kind.replace(/_/g, " "), x.title); });
      }
      if (d.tools.length) {
        var u = group(box, "What it did"); var ul = el("ul", "tools");
        d.tools.forEach(function (x) { ul.appendChild(el("li", x.status, TOOL[x.name] || x.name.replace(/_/g, " "))); });
        u.appendChild(ul);
      }
      if (d.summary) { var m = group(box, "Summary"); m.appendChild(el("p", "sum", d.summary)); }
      if (!box.childNodes.length) box.appendChild(el("p", "empty", "Nothing recorded yet."));
      $("record").replaceChildren(box);
    }).catch(function () {});
  }
  setInterval(function () { if (call && call.id) refresh(); }, 4000);

  // ---- keypad, transfer, typing -------------------------------------------------------------
  var digits = ""; var digitTimer = null;
  function showPad(on) { $("keys").hidden = !on; $("pad").setAttribute("aria-expanded", String(on)); $("keys").classList.remove("asked"); }
  function press(k) {
    if (!call || document.body.dataset.state === "transfer") return;
    digits += k; clearTimeout(digitTimer);
    var flush = function () { var d = digits; digits = ""; if (d) input({ kind: "dtmf", digits: d.slice(0, 32) }, "Keypad " + d); };
    if (k === "#") flush(); else digitTimer = setTimeout(flush, 1100);
  }
  $("pad").onclick = function () { showPad($("keys").hidden); };
  document.querySelectorAll("[data-key]").forEach(function (b) { b.onclick = function () { press(b.dataset.key); }; });
  document.querySelectorAll("[data-transfer]").forEach(function (b) {
    b.onclick = function () {
      var c = call; if (!c) return; var result = b.dataset.transfer;
      $("transfer").hidden = true; setState("thinking");
      api("/api/calls/" + c.id + "/transfer-result", { result: result })
        .then(function (r) { return takeTurn(r, c, newTurn(c)); })
        .then(function () { if (result === "connected" && call === c) return end(c, "transferred"); });
    };
  });
  $("orb").onclick = function () { if (!call) start(); else if (call.play) interrupt(); };
  $("hang").onclick = function () { end(call, "caller_hangup"); };
  $("mute").onclick = function () {
    mic.muted = !mic.muted; $("mute").textContent = mic.muted ? "Unmute" : "Mute";
    $("mute").setAttribute("aria-pressed", String(mic.muted));
    if (mic.muted) { stopSilence(); reset(); mic.level = 0; }
    if (document.body.dataset.state === "listening") listen();
  };
  $("say").onsubmit = function (e) {
    e.preventDefault(); var t = $("words").value.trim(); if (!t || !call) return;
    $("words").value = ""; mark.speechEnd = performance.now(); input({ kind: "speech", text: t }, t);
  };
  document.addEventListener("keydown", function (e) {
    var tag = (e.target && e.target.tagName) || "";
    if (tag === "INPUT" || tag === "BUTTON" || tag === "SUMMARY" || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.code === "Space") { e.preventDefault(); $("orb").onclick(); }
    else if (e.code === "Escape" && call) end(call, "caller_hangup");
    else if (/^[0-9*#]$/.test(e.key) && call) press(e.key);
  });
  window.addEventListener("pagehide", function () {
    if (call && call.id) fetch("/api/calls/" + call.id + "/end", { method: "POST", keepalive: true, headers: { "content-type": "application/json" }, body: JSON.stringify({ reason: "caller_hangup" }) });
  });

  // ---- the ring around the button ----------------------------------------------------------
  var ring = $("ring"); var pen = ring.getContext("2d"); var eased = 0;
  var still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  function draw(t) {
    var target = 0; var s = document.body.dataset.state;
    if (s === "speaking" && out.meter) {
      var d = new Uint8Array(out.meter.frequencyBinCount); out.meter.getByteTimeDomainData(d);
      var m = 0; for (var i = 0; i < d.length; i++) m = Math.max(m, Math.abs(d[i] - 128)); target = Math.min(1, m / 70);
    } else if (s === "hearing" || s === "listening") target = Math.min(1, mic.level * 9);
    else if (s === "thinking" || s === "dialing") target = 0.25 + 0.15 * Math.sin(t / 260);
    eased += (target - eased) * 0.22;
    var W = ring.width; var C = W / 2; pen.clearRect(0, 0, W, W);
    var color = s === "speaking" ? "139,124,255" : s === "hearing" || s === "listening" ? "228,245,122" : s === "transfer" ? "251,146,60" : "161,161,176";
    for (var k = 0; k < 3; k++) {
      pen.beginPath();
      for (var a = 0; a <= 120; a++) {
        var ang = a / 120 * Math.PI * 2;
        var wob = still ? 0 : Math.sin(ang * (3 + k) + t / (420 + k * 130)) * (4 + eased * 26) * (1 - k * 0.2);
        var R = 188 + k * 16 + eased * 22 + wob;
        var x = C + Math.cos(ang) * R; var y = C + Math.sin(ang) * R;
        if (a === 0) pen.moveTo(x, y); else pen.lineTo(x, y);
      }
      pen.closePath(); pen.lineWidth = 3 - k * 0.7; pen.strokeStyle = "rgba(" + color + "," + (0.75 - k * 0.22) + ")"; pen.stroke();
    }
    requestAnimationFrame(draw);
  }
  requestAnimationFrame(draw);

  // ---- the test plan, kept in this browser -----------------------------------------------
  var KEY = "testphone.plan"; var plan = {};
  try { plan = JSON.parse(localStorage.getItem(KEY) || "{}") || {}; } catch (e) { plan = {}; }
  function paint() {
    var n = 0; var all = document.querySelectorAll("[data-case]");
    all.forEach(function (li) {
      var p = plan[li.dataset.case] || {}; li.dataset.result = p.result || "";
      if (p.result) n++; var note = li.querySelector(".note"); if (document.activeElement !== note) note.value = p.note || "";
    });
    $("score").textContent = n + " / " + all.length;
    try { localStorage.setItem(KEY, JSON.stringify(plan)); } catch (e) { /* not kept */ }
  }
  document.querySelectorAll("[data-case]").forEach(function (li) {
    var id = li.dataset.case;
    li.querySelectorAll("[data-mark]").forEach(function (b) {
      b.onclick = function () {
        var p = plan[id] || {}; p.result = p.result === b.dataset.mark ? "" : b.dataset.mark; p.call = (call && call.id) || last; plan[id] = p; paint();
      };
    });
    li.querySelector(".note").oninput = function (e) { var p = plan[id] || {}; p.note = e.target.value; plan[id] = p; paint(); };
  });
  $("copy").onclick = function () {
    var rows = [];
    document.querySelectorAll("[data-case]").forEach(function (li) {
      var p = plan[li.dataset.case] || {};
      rows.push((p.result || "not run").toUpperCase() + " | " + li.querySelector("summary").textContent + (p.note ? " | " + p.note : "") + (p.call ? " | call " + p.call : ""));
    });
    navigator.clipboard.writeText(rows.join("\\n")).then(function () { $("copy").textContent = "Copied"; setTimeout(function () { $("copy").textContent = "Copy results"; }, 1500); });
  };

  fetch("/api/config").then(function (r) { return r.json(); }).then(function (c) {
    cfg = c; $("model").textContent = c.model; $("voice").textContent = c.voice ? "local voice" : "no voice box: type instead";
    $("caller").textContent = c.caller_id;
    if (c.inspection_url) { $("inspection").href = c.inspection_url; $("inspection").hidden = false; }
    paint(); setState("idle");
  });
})();
`;
