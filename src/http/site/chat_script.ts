/*
 * The chat in the browser. Plain script from this site, no inline code. Everything received is
 * put on the page as text, never as markup. It knows no conversation id and no token of the
 * brain; what it sends back about the last reply is only the id of a reply it has put on screen.
 */
export const CHAT_JS = `"use strict";
(() => {
  const KEY = "chat";
  const pageBox = document.querySelector("[data-chat]");
  const opener = document.querySelector(".chat-open");
  if (!pageBox && !opener) return;
  const el = (tag, cls, text) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text) node.textContent = text;
    return node;
  };
  let state = { token: "", lines: [], reply: null, ended: false };
  try {
    const kept = JSON.parse(sessionStorage.getItem(KEY) || "null");
    if (kept && Array.isArray(kept.lines)) state = Object.assign(state, kept, { token: "" });
  } catch { /* a private window keeps nothing */ }
  const keep = () => {
    try {
      sessionStorage.setItem(KEY, JSON.stringify({ lines: state.lines.slice(-60), reply: state.reply, ended: state.ended }));
    } catch { /* nothing kept */ }
  };
  let box, list, field, sendButton, busy = false;
  const show = (who, text) => {
    const item = el("li", who === "you" ? "you" : who === "note" ? "note" : "");
    if (who !== "note") item.append(el("b", "", who === "you" ? "You" : "Assistant"), document.createElement("br"));
    item.append(document.createTextNode(text));
    list.append(item);
    list.scrollTop = list.scrollHeight;
  };
  const say = (who, text) => {
    state.lines.push([who, text]);
    show(who, text);
    keep();
  };
  const call = async (path, body) => {
    const res = await fetch(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      credentials: "same-origin",
    });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, data };
  };
  const build = (inPage) => {
    box = inPage || el("section", "chat float");
    if (!inPage) {
      box.setAttribute("role", "dialog");
      box.setAttribute("aria-label", "Chat with the automated assistant");
      document.body.append(box);
    }
    box.textContent = "";
    const head = el("header");
    head.append(el("h2", "", "Automated assistant"));
    if (!inPage) {
      const close = el("button", "plain", "Close");
      close.type = "button";
      close.addEventListener("click", hide);
      head.append(close);
    }
    list = el("ul", "said");
    list.setAttribute("role", "log");
    list.setAttribute("aria-live", "polite");
    list.setAttribute("aria-label", "Conversation");
    list.tabIndex = 0;
    const form = el("form");
    const label = el("label", "decoy", "Your message");
    label.htmlFor = "chat-text";
    field = el("input");
    field.type = "text";
    field.id = "chat-text";
    field.maxLength = 2000;
    field.autocomplete = "off";
    sendButton = el("button", "", "Send");
    sendButton.type = "submit";
    form.append(label, field, sendButton);
    form.addEventListener("submit", onSend);
    box.append(head, list, form);
    for (const [who, text] of state.lines) show(who, text);
  };
  const open = async () => {
    if (state.token) return true;
    const { ok, data } = await call("/chat/open", {}).catch(() => ({ ok: false, data: {} }));
    if (!ok) {
      show("note", data.words || "The assistant cannot be reached right now. Please use the request form or contact us directly.");
      return false;
    }
    state.token = data.token;
    if (state.lines.length === 0) say("note", data.disclosure);
    return true;
  };
  let pending = null;
  const onSend = async (event) => {
    event.preventDefault();
    const text = field.value.trim();
    if (!text || busy) return;
    if (!pending || pending.text !== text) {
      pending = { text, message_id: crypto.randomUUID() };
      say("you", text);
    }
    busy = true;
    sendButton.disabled = true;
    const waiting = el("li", "note", "Writing...");
    list.append(waiting);
    list.scrollTop = list.scrollHeight;
    try {
      if (!(await open())) return;
      const { ok, data } = await call("/chat/messages", {
        token: state.token,
        message_id: pending.message_id,
        text: pending.text,
        in_reply_to: state.reply,
      });
      waiting.remove();
      if (!ok) {
        if (data.code === "reopen") state.token = "";
        show("note", data.words || "That did not go through. Press Send to try again.");
        return;
      }
      pending = null;
      field.value = "";
      for (const line of data.replies) say("them", line);
      state.reply = data.turn_id;
      if (data.ended) say("note", "The chat has ended. Write again to start a new one.");
      keep();
    } catch {
      show("note", "That did not go through. Press Send to try again.");
    } finally {
      waiting.remove();
      busy = false;
      sendButton.disabled = false;
      field.focus();
    }
  };
  // D-165: while a chat is open, ask every 5 s whether someone from the team wrote in it.
  let polling = false;
  const poll = async () => {
    if (polling || busy || !state.token || state.ended || state.lines.every(([who]) => who !== "you")) return;
    polling = true;
    try {
      const { ok, data } = await call("/chat/updates", { token: state.token });
      if (!ok || busy) return;
      for (const line of data.replies || []) say("them", line);
      if (data.turn_id) state.reply = data.turn_id;
      if (data.ended) say("note", "The chat has ended. Write again to start a new one.");
      keep();
    } catch { /* asked again in 5 s */ } finally {
      polling = false;
    }
  };
  setInterval(poll, 5000);
  const hide = () => {
    box.hidden = true;
    opener.hidden = false;
    opener.focus();
  };
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && box && !box.hidden && !pageBox) hide();
  });
  if (pageBox) {
    build(pageBox);
    open();
  } else {
    opener.addEventListener("click", (event) => {
      event.preventDefault();
      if (!box) build(null);
      box.hidden = false;
      opener.hidden = true;
      open();
      field.focus();
    });
  }
})();
`;
