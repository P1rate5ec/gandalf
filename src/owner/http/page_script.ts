/** The microphone's audio worklet (as the test phone's): 16 kHz mono frames. */
export const CAPTURE_JS = `
class Capture extends AudioWorkletProcessor {
  constructor() { super(); this.hold = []; this.held = 0; }
  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (channel) {
      this.hold.push(channel.slice(0)); this.held += channel.length;
      if (this.held >= 512) {
        const out = new Float32Array(this.held); let at = 0;
        for (const part of this.hold) { out.set(part, at); at += part.length; }
        this.hold = []; this.held = 0;
        this.port.postMessage(out, [out.buffer]);
      }
    }
    return true;
  }
}
registerProcessor("capture", Capture);
`;

/**
 * The owner's page, plain script; every value is written with textContent. Half duplex on
 * purpose: while the assistant speaks, microphone frames are dropped (and the server ignores
 * any answer until it is told the speech ended), so its own voice can approve nothing. An open
 * question or approval is spoken as it arrives, and the next thing said answers it.
 */
export const OWNER_JS = `"use strict";
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var el = function (tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined && text !== null) n.textContent = String(text); return n; };
  var KEY = "owner.token", token = "";
  try {
    var m = /^#token=([A-Za-z0-9._~-]{32,200})$/.exec(location.hash);
    if (m) { sessionStorage.setItem(KEY, m[1]); history.replaceState(null, "", "/"); }
    token = sessionStorage.getItem(KEY) || "";
  } catch (e) { token = ""; }
  function call(path, body, type, askedId) {
    var o = { method: body === undefined ? "GET" : "POST", headers: { authorization: "Bearer " + token } };
    if (askedId) o.headers["x-asked"] = askedId;
    if (body !== undefined) { o.headers["content-type"] = type || "application/json"; o.body = type ? body : JSON.stringify(body); }
    return fetch(path, o);
  }
  function json(path, body) { return call(path, body).then(function (r) { if (!r.ok) throw new Error(String(r.status)); return r.json(); }); }

  var cfg = null, started = false, asked = null, conversation = null, current = null;
  var NAMES = { idle: "Ready", listening: "Listening", hearing: "Hearing you", thinking: "Thinking", speaking: "Speaking", off: "Off" };
  function setState(s) { document.body.dataset.state = s; $("state").textContent = s === "listening" && asked ? (asked.kind === "approval" ? "Say yes or no" : "Say your answer") : NAMES[s] || s; $("orb").textContent = s === "speaking" ? "Speaking" : started ? "Mute" : "Talk"; }
  function rest() { if (speaking) return; setState(started && mic.on ? "listening" : "idle"); }
  function line(who, text) { var li = el("li", who === "You" ? "you" : ""); li.appendChild(el("b", "", who)); li.appendChild(document.createTextNode(text)); $("log").appendChild(li); $("log").scrollTop = $("log").scrollHeight; }

  // speech out: one at a time, in order
  var ctx = null, speaking = false, queue = [];
  function audio() { if (!ctx) ctx = new AudioContext(); return ctx; }
  function localVoice() { if (!window.speechSynthesis) return null; var all = speechSynthesis.getVoices().filter(function (v) { return v.localService && /^en/i.test(v.lang); }); return all.find(function (v) { return /premium|enhanced|samantha/i.test(v.name); }) || all[0] || null; }
  function pieces(text) { var out = []; var rest = text; while (rest.length > 600) { var cut = rest.lastIndexOf(". ", 600); if (cut < 100) cut = rest.lastIndexOf(" ", 600); if (cut < 100) cut = 600; out.push(rest.slice(0, cut + 1)); rest = rest.slice(cut + 1); } if (rest.trim()) out.push(rest); return out; }
  function playOne(text) {
    return (cfg && cfg.voice ? call("/api/speak", { text: text }).then(function (r) { if (!r.ok) throw new Error("voice"); return r.arrayBuffer(); }).then(function (b) { return audio().decodeAudioData(b); }) : Promise.reject(new Error("none"))).then(function (buffer) {
      return new Promise(function (done) { var n = audio().createBufferSource(); n.buffer = buffer; n.connect(audio().destination); n.onended = done; n.start(); });
    }, function () {
      return new Promise(function (done) { var v = localVoice(); if (!v) { setTimeout(done, Math.min(4000, 400 + text.length * 30)); return; } var u = new SpeechSynthesisUtterance(text); u.voice = v; u.onend = u.onerror = function () { done(); }; speechSynthesis.speak(u); });
    });
  }
  function say(text, after) { if (!text) { if (after) after(); return; } queue.push({ text: text, after: after }); pump(); }
  function pump() {
    if (speaking || talking || !queue.length) return; // the owner finishes first
    var item = queue.shift(); speaking = true; reset(); setState("speaking"); $("live").textContent = item.text;
    pieces(item.text).reduce(function (p, t) { return p.then(function () { return playOne(t); }); }, Promise.resolve()).then(function () {
      // a moment for the room to go quiet before the microphone counts
      return new Promise(function (r) { setTimeout(r, 350); });
    }).then(function () { speaking = false; reset(); if (item.after) item.after(); if (queue.length) pump(); else rest(); });
  }

  // what is waiting is spoken unprompted, oldest first, one at a time
  var asking = false;
  function askNext() {
    if (asking || asked || !started) return;
    asking = true;
    json("/api/voice/next", {}).then(function (r) {
      asking = false;
      if (!r.asked) { rest(); return; }
      asked = r.asked; line("Assistant", asked.speak);
      var id = asked.request_id;
      say(asked.speak, function () { json("/api/voice/spoken", { request_id: id }).then(function () { if (asked && asked.request_id === id) asked.open = true; }).catch(function () {}).then(rest); });
    }).catch(function () { asking = false; });
  }
  function heard(r) {
    line("You", r.text);
    if (r.stopped !== undefined) { asked = null; say(r.stopped ? "Stopped." : "Nothing was running."); refresh(); askNextSoon(); return; }
    if (r.outcome !== undefined) {
      var o = r.outcome; asked = null;
      if (o === "approved") say("Approved."); else if (o === "refused") say("Refused."); else if (o === "answered") say("Thanks.");
      else if (o === "unclear") say("I need a plain yes or no.");
      else if (o !== "ignored") say("That did not count. I will ask again.");
      refresh(); askNextSoon(); return;
    }
    submit(r.text, "voice");
  }
  function askNextSoon() { var wait = setInterval(function () { if (speaking || queue.length) return; clearInterval(wait); askNext(); }, 200); }
  function submit(text, source) {
    setState("thinking");
    var body = { text: text, source: source }; if (conversation) body.conversation_id = conversation;
    return call("/api/say", body).then(function (r) { return r.json().then(function (b) {
      if (!r.ok) { say(b.code === "busy" ? "I already have four tasks running." : b.code === "off" ? "No model is configured." : "I could not start that."); return; }
      if (b.stopped !== undefined) { say(b.stopped ? "Stopped." : "Nothing was running."); return; }
      if (b.briefed !== undefined) return;
      current = b.task_id; if (!conversation) conversation = b.task_id; refresh();
    }); }).catch(function () { say("The assistant's server did not answer."); }).then(function () { setTimeout(rest, 300); });
  }

  // the microphone: an adaptive level gate, one clip per utterance
  var mic = { on: false, stream: null, ctx: null }, g, FRAME = 0.032, talking = false;
  function reset() { g = { noise: g ? g.noise : 0.004, loud: 0, quiet: 0, pre: [], clip: [], voiced: 0 }; talking = false; }
  reset();
  mic.open = function () {
    if (!cfg.voice || !navigator.mediaDevices) return Promise.resolve();
    return navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } }).then(function (s) {
      mic.stream = s; mic.ctx = new AudioContext({ sampleRate: 16000 });
      return mic.ctx.audioWorklet.addModule("/capture.js").then(function () {
        var n = new AudioWorkletNode(mic.ctx, "capture"); mic.ctx.createMediaStreamSource(s).connect(n);
        n.port.onmessage = function (e) { frame(e.data); }; mic.on = true; reset();
      });
    }).catch(function () { $("live").textContent = "No microphone: type instead."; mic.close(); });
  };
  mic.close = function () { mic.on = false; reset(); if (mic.stream) mic.stream.getTracks().forEach(function (t) { t.stop(); }); if (mic.ctx) mic.ctx.close(); mic.stream = null; mic.ctx = null; };
  function frame(data) {
    if (!mic.on || speaking || (queue.length && !talking)) return; // it never hears itself
    var sum = 0; for (var i = 0; i < data.length; i++) sum += data[i] * data[i];
    var rms = Math.sqrt(sum / data.length), loud = rms > Math.max(0.012, g.noise * 3.2);
    if (!talking) {
      if (!loud) g.noise = g.noise * 0.95 + rms * 0.05;
      g.pre.push(data); if (g.pre.length > 12) g.pre.shift();
      g.loud = loud ? g.loud + 1 : Math.max(0, g.loud - 1);
      if (g.loud >= 4) { talking = true; g.clip = g.pre.slice(); g.voiced = g.loud; g.quiet = 0; setState("hearing"); }
      return;
    }
    g.clip.push(data); if (loud) { g.quiet = 0; g.voiced++; } else g.quiet++;
    if (g.quiet * FRAME >= 0.8 || g.clip.length * FRAME > 28) { var clip = g.clip, voiced = g.voiced; reset(); if (voiced * FRAME < 0.16) rest(); else hear(clip); pump(); }
  }
  function wav(frames) {
    var n = frames.reduce(function (a, f) { return a + f.length; }, 0), b = new ArrayBuffer(44 + n * 2), v = new DataView(b);
    var w = function (o, s) { for (var i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    w(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); w(8, "WAVEfmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, 16000, true); v.setUint32(28, 32000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, "data"); v.setUint32(40, n * 2, true);
    var o = 44; frames.forEach(function (f) { for (var i = 0; i < f.length; i++, o += 2) { var s = Math.max(-1, Math.min(1, f[i])); v.setInt16(o, s < 0 ? s * 32768 : s * 32767, true); } });
    return b;
  }
  function hear(frames) {
    setState("thinking");
    call("/api/hear", wav(frames), "audio/wav", asked && asked.open ? asked.request_id : "").then(function (r) { return r.ok ? r.json() : { text: "" }; }).catch(function () { return { text: "" }; }).then(function (r) {
      if (!r.text) { rest(); return; } heard(r);
    });
  }

  // the event stream, resumed from the last event
  var last = null;
  var SILENT = { agent_started: 1, agent_finished: 1, session_handover: 1, question: 1, approval_requested: 1, question_answered: 1, approval_answered: 1 };
  var NOTED = { task_finished: 1, reminder: 1, briefing: 1, debrief: 1 };
  function onEvent(e) {
    refresh();
    if (e.kind === "question" || e.kind === "approval_requested") { askNext(); return; }
    if (e.kind === "question_answered" || e.kind === "approval_answered") { if (asked && asked.ref_id === e.ref_id) { asked = null; askNextSoon(); } return; }
    if (e.kind === "task_finished" || !SILENT[e.kind]) { if (NOTED[e.kind]) line("Assistant", e.speak); if (started) say(e.speak); }
  }
  function listen() {
    var o = { headers: { authorization: "Bearer " + token } }; if (last !== null) o.headers["last-event-id"] = String(last);
    fetch("/api/events", o).then(function (r) {
      if (!r.ok) throw new Error("stream");
      var reader = r.body.getReader(), dec = new TextDecoder(), buf = "";
      function step() { return reader.read().then(function (x) {
        if (x.done) throw new Error("ended");
        buf += dec.decode(x.value, { stream: true }); var parts = buf.split("\\n\\n"); buf = parts.pop();
        parts.forEach(function (p) {
          var from = /^: from (\\d+)/.exec(p); if (from && last === null) last = Number(from[1]);
          p.split("\\n").forEach(function (l) { if (l.indexOf("data: ") === 0) { var e = JSON.parse(l.slice(6)); last = e.id; onEvent(e); } });
        });
        return step();
      }); }
      return step();
    }).catch(function () { setTimeout(listen, 2000); });
  }

  // what is on the page
  function approve(a, answer) { call("/api/approvals/" + a.id, { answer: answer, shown_sha256: a.payload_sha256 }).then(function (r) { if (!r.ok) $("live").textContent = "That was not accepted."; refresh(); }); }
  function card(a) {
    var c = el("div", "card"); c.appendChild(el("p", "", a.run + " wants to " + a.summary)); c.appendChild(el("pre", "", a.action + " " + a.payload)); if (a.attachment) c.appendChild(el("pre", "", a.attachment));
    c.appendChild(el("p", "hint", "SHA-256 " + a.payload_sha256));
    var row = el("div", "row"), yes = el("button", "", "Approve"), no = el("button", "quiet", "Refuse"); yes.onclick = function () { approve(a, "approve"); }; no.onclick = function () { approve(a, "decline"); }; row.append(yes, no); c.appendChild(row); return c;
  }
  function ask(q) {
    var c = el("div", "card"); c.appendChild(el("p", "", q.run + " asks: " + q.question)); var f = el("form"), i = el("input"), b = el("button", "", "Answer"); i.setAttribute("aria-label", "Your answer"); f.append(i, b);
    f.onsubmit = function (e) { e.preventDefault(); if (i.value.trim()) call("/api/questions/" + q.id, { answer: i.value.trim() }).then(refresh); }; c.appendChild(f); return c;
  }
  var shown = "", timer = null;
  // control of the computer: on for what, how long is left, and off again; said aloud
  var held = {}, ticking = null;
  function control(list) {
    list = list || []; var now = {}, parts = [];
    list.forEach(function (c) {
      var m = Math.max(1, Math.ceil(c.seconds_left / 60)); now[c.task_id] = true;
      var left = m + (m === 1 ? " minute" : " minutes") + " left";
      parts.push("Controlling your computer for: " + c.task + ". " + left + ".");
      if (!held[c.task_id]) { held[c.task_id] = { warned: false }; say("I have control of the computer for: " + c.task.slice(0, 200) + ". " + left + ". Say stop to end it."); }
      if (c.seconds_left <= 120 && !held[c.task_id].warned) { held[c.task_id].warned = true; if (c.seconds_left > 0) say("Control of the computer ends in two minutes."); }
    });
    Object.keys(held).forEach(function (id) { if (!now[id]) { delete held[id]; say("I no longer control the computer."); } });
    $("control").textContent = parts.join(" ");
    clearTimeout(ticking); ticking = list.length ? setTimeout(function () { refresh(); }, 2000) : null;
  }
  function refresh() {
    clearTimeout(timer); timer = setTimeout(function () {
      json("/api/state").then(function (s) {
        control(s.control);
        var key = JSON.stringify([s.approvals, s.questions]); var box = $("waiting"); var typing = box.contains(document.activeElement) && document.activeElement.value;
        if (key !== shown && !typing) { shown = key; box.replaceChildren.apply(box, s.approvals.map(card).concat(s.questions.map(ask))); if (!box.firstChild) box.appendChild(el("p", "empty", "Nothing is waiting.")); }
        if (!current && s.tasks[0]) current = s.tasks[0].id;
        if (!current) return;
        return json("/api/tasks/" + current).then(function (t) {
          $("task").textContent = t.state.replace(/_/g, " "); $("agents").textContent = t.runs.map(function (r) { return r.title + ": " + r.state.replace(/_/g, " "); }).join(" · ");
          $("steps").replaceChildren.apply($("steps"), t.steps.slice(-80).map(function (x) { var li = el("li"); li.appendChild(el("b", "", x.run + " · " + (x.tool || x.kind) + " ")); li.appendChild(document.createTextNode((x.kind === "tool_result" ? "-> " : "") + x.text.slice(0, 600))); return li; }));
          $("steps").scrollTop = $("steps").scrollHeight; if (t.live) refresh();
        });
      }).catch(function () {});
    }, 700);
  }

  $("orb").onclick = function () {
    if (!started) { started = true; audio().resume(); mic.open().then(function () { rest(); askNext(); }); return; }
    started = false; asked = null; mic.close(); rest();
  };
  $("say").onsubmit = function (e) { e.preventDefault(); var t = $("words").value.trim(); if (!t) return; $("words").value = ""; line("You", t); submit(t, "assistant_page"); };
  $("stop").onclick = function () { submit("stop", "assistant_page"); };
  $("fresh").onclick = function () { conversation = null; $("log").replaceChildren(); };
  // "Pair a phone": the QR is drawn from its modules on a light square, so it scans in dark mode too.
  var pairTimer = null;
  function qrSvg(rows) {
    var NS = "http://www.w3.org/2000/svg", pad = 4, n = rows.length + pad * 2, d = "";
    rows.forEach(function (row, y) { row.forEach(function (dark, x) { if (dark) d += "M" + (x + pad) + " " + (y + pad) + "h1v1h-1z"; }); });
    var svg = document.createElementNS(NS, "svg"); svg.setAttribute("viewBox", "0 0 " + n + " " + n); svg.setAttribute("role", "img"); svg.setAttribute("aria-label", "Pairing QR code");
    var bg = document.createElementNS(NS, "rect"); bg.setAttribute("width", String(n)); bg.setAttribute("height", String(n)); bg.setAttribute("fill", "#fff"); svg.appendChild(bg);
    var p = document.createElementNS(NS, "path"); p.setAttribute("d", d); p.setAttribute("fill", "#000"); p.setAttribute("shape-rendering", "crispEdges"); svg.appendChild(p);
    return svg;
  }
  $("pair").onclick = function () {
    var box = $("pairing"); $("pair").disabled = true; box.replaceChildren(el("p", "hint", "Making a code..."));
    if (pairTimer) { clearTimeout(pairTimer); pairTimer = null; }
    call("/api/phone/pair", {}).then(function (r) { return r.json().then(function (b) { return { ok: r.ok, body: b }; }); }).then(function (res) {
      $("pair").disabled = false;
      if (!res.ok) { box.replaceChildren(el("p", "", res.body && res.body.problem ? res.body.problem : "No code could be made. Try again.")); return; }
      var o = res.body, until = new Date(o.expires_at);
      box.replaceChildren(qrSvg(o.qr), el("p", "", "In the Gandalf app, tap Pair and scan this, or type:"), el("p", "code", o.code), el("p", "address", o.url), el("p", "hint", "Works once, until " + until.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) + "."));
      $("pair").textContent = "New code";
      pairTimer = setTimeout(function () { box.replaceChildren(el("p", "hint", "That code has expired. Press New code for another.")); }, Math.max(0, until.getTime() - Date.now()));
    }).catch(function () { $("pair").disabled = false; box.replaceChildren(el("p", "", "No code could be made. Try again.")); });
  };
  if (token) json("/api/config").then(function (c) {
    cfg = c; $("model").textContent = c.off_reason ? "off" : c.model; $("voice").textContent = c.voice ? "local voice" : "no voice box: type instead";
    c.drivers.forEach(function (d) { var li = el("li"); li.appendChild(el("b", "", d.name + " ")); li.appendChild(el("span", d.state, d.state)); li.appendChild(document.createTextNode(" - " + d.note)); $("drivers").appendChild(li); });
    ["orb", "words", "send", "stop", "fresh"].forEach(function (id) { $(id).disabled = false; });
    if (c.pair) { $("phone").hidden = false; $("pair").disabled = false; }
    if (c.off_reason) { setState("off"); $("live").textContent = c.off_reason; } else setState("idle");
    listen(); refresh();
  }).catch(function () { $("state").textContent = "This link is no longer valid. Open the new one."; });
})();
`;
