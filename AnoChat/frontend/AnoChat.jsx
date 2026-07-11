import { useState, useEffect, useRef } from "react";

// ── Tokens ────────────────────────────────────────────────────────────────────
const BG      = "#0a0a0a";
const SURFACE = "#1a1a1a";
const BORDER  = "#2a2a2a";
const MUTED   = "#666";
const WHITE   = "#f0f0f0";

const STATUS_COLORS = {
  connected:  "#52b052",
  connecting: "#e0c252",
  offline:    "#e05252",
};

// ── Clipboard ─────────────────────────────────────────────────────────────────
function copyText(text) {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    return navigator.clipboard.writeText(text).then(() => true).catch(() => execCopy(text));
  }
  return Promise.resolve(execCopy(text));
}
function execCopy(text) {
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    Object.assign(ta.style, { position:"fixed", top:"0", left:"0", width:"2em", height:"2em",
      padding:"0", border:"none", outline:"none", boxShadow:"none", background:"transparent" });
    document.body.appendChild(ta);
    ta.focus(); ta.select(); ta.setSelectionRange(0, 99999);
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch { return false; }
}

const generateRoomKey = () => Math.floor(100000 + Math.random() * 900000).toString();

// ── Crypto Adapter (AES-GCM, key derived from room key via SHA-256) ───────────
async function deriveKey(roomKey) {
  const enc = new TextEncoder().encode(roomKey);
  const keyMaterial = await crypto.subtle.importKey("raw", enc, "PBKDF2", false, ["deriveKey"]);
  const salt = new TextEncoder().encode("anochat-salt-v1");
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt, iterations: 100000, hash: "SHA-256" },
    keyMaterial,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

function makeCryptoAdapter(roomKey) {
  let keyPromise = null;
  const getKey = () => { if (!keyPromise) keyPromise = deriveKey(roomKey); return keyPromise; };

  return {
    async encrypt(plaintext) {
      const key = await getKey();
      const iv  = crypto.getRandomValues(new Uint8Array(12));
      const enc = new TextEncoder().encode(plaintext);
      const buf = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, enc);
      return {
        ciphertext: btoa(String.fromCharCode(...new Uint8Array(buf))),
        iv: btoa(String.fromCharCode(...iv)),
      };
    },
    async decrypt({ ciphertext, iv }) {
      const key    = await getKey();
      const ivBuf  = Uint8Array.from(atob(iv),  c => c.charCodeAt(0));
      const ctBuf  = Uint8Array.from(atob(ciphertext), c => c.charCodeAt(0));
      const plain  = await crypto.subtle.decrypt({ name: "AES-GCM", iv: ivBuf }, key, ctBuf);
      return new TextDecoder().decode(plain);
    },
  };
}

// ── Room key hasher ───────────────────────────────────────────────────────────
async function hashRoomKey(roomKey) {
  const enc    = new TextEncoder().encode(roomKey);
  const digest = await crypto.subtle.digest("SHA-256", enc);
  return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, "0")).join("");
}

// ── WebSocket client (anochatClient logic inlined) ────────────────────────────
function connectRoom(roomKey, callbacks, cryptoAdapter) {
  let ws;
  let closedByClient  = false;
  let reconnectAttempt = 0;

  const connect = async () => {
    callbacks.onStatusChange("connecting");
    const roomHash = await hashRoomKey(roomKey);
    const proto    = window.location.protocol === "https:" ? "wss" : "ws";
    ws = new WebSocket(`${proto}://${window.location.host}/ws`);

    ws.onopen = () => {
      reconnectAttempt = 0;
      ws.send(JSON.stringify({ type: "join", roomHash, protocolVersion: 1 }));
    };

    ws.onmessage = async (evt) => {
      const frame = JSON.parse(evt.data);
      switch (frame.type) {
        case "joined":
          callbacks.onStatusChange("connected");
          callbacks.onPresence(frame.userCount);
          if (frame.history?.length) {
            const decrypted = await Promise.all(
              frame.history.map(async (h) => ({
                id:   h.ts,
                text: await cryptoAdapter.decrypt(h.payload),
                self: false,
                ts:   new Date(h.ts),
              }))
            );
            callbacks.onHistory(decrypted);
          }
          break;
        case "message": {
          const text = await cryptoAdapter.decrypt(frame.payload);
          callbacks.onMessage({ id: frame.relayedAt, text, self: false, ts: new Date(frame.relayedAt) });
          break;
        }
        case "presence":
          callbacks.onPresence(frame.userCount);
          break;
        case "error":
          console.warn("AnoChat error:", frame.code, frame.message);
          break;
      }
    };

    ws.onclose = () => {
      callbacks.onStatusChange("offline");
      if (!closedByClient) {
        const delay = Math.min(1000 * 2 ** reconnectAttempt, 15000);
        reconnectAttempt += 1;
        setTimeout(connect, delay);
      }
    };

    ws.onerror = () => callbacks.onStatusChange("offline");
  };

  connect();

  return {
    sendMessage: async (plaintext) => {
      if (!ws || ws.readyState !== WebSocket.OPEN) return false;
      const roomHash = await hashRoomKey(roomKey);
      const payload  = await cryptoAdapter.encrypt(plaintext);
      ws.send(JSON.stringify({ type: "message", roomHash, payload }));
      return true;
    },
    disconnect: () => { closedByClient = true; ws?.close(); },
  };
}

// ── Screens ───────────────────────────────────────────────────────────────────

function HomeScreen({ onCreateRoom, onJoinRoom }) {
  return (
    <div style={s.screen}>
      <h1 style={s.logo}>AnoChat</h1>
      <div style={s.buttonGroup}>
        <button style={s.btnPrimary} onClick={onCreateRoom}>Create room</button>
        <button style={s.btnOutline} onClick={onJoinRoom}>Join room</button>
      </div>
    </div>
  );
}

function CreateRoomScreen({ onBack, onEnter }) {
  const [roomKey]    = useState(generateRoomKey);
  const [copyStatus, setCopyStatus] = useState("idle");

  const handleCopy = () => {
    copyText(roomKey).then((ok) => {
      setCopyStatus(ok ? "ok" : "fail");
      setTimeout(() => setCopyStatus("idle"), 2000);
    });
  };

  const copyLabel = copyStatus === "ok" ? "✓ Copied!" : copyStatus === "fail" ? "Copy manually below" : "Copy key";
  const copyColor = copyStatus === "ok" ? "#52b052"  : copyStatus === "fail" ? "#e05252"             : MUTED;

  return (
    <div style={s.screen}>
      <button style={s.back} onClick={onBack}>‹ Back</button>
      <h1 style={s.logo}>AnoChat</h1>
      <div style={s.section}>
        <p style={s.label}>ROOM KEY</p>
        <div style={s.keyRow}>
          {roomKey.split("").map((d, i) => <div key={i} style={s.keyBox}>{d}</div>)}
        </div>
        {copyStatus === "fail" && (
          <p style={s.keyFallback} onClick={(e) => {
            const r = document.createRange(); r.selectNodeContents(e.currentTarget);
            const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(r);
          }}>{roomKey}</p>
        )}
        <button style={{ ...s.btnDark, color: copyColor }} onClick={handleCopy}>{copyLabel}</button>
      </div>
      <button style={s.btnPrimary} onClick={() => onEnter(roomKey)}>Enter room</button>
    </div>
  );
}

function JoinRoomScreen({ onBack, onEnter }) {
  const [digits, setDigits] = useState(Array(6).fill(""));
  const refs = Array.from({ length: 6 }, () => useRef(null));

  useEffect(() => { refs[0].current?.focus(); }, []);

  const value = digits.join("");
  const ready = value.length === 6 && digits.every(d => d !== "");
  const focusBox = (i) => refs[Math.max(0, Math.min(5, i))].current?.focus();

  const handleKeyDown = (i, e) => {
    if (e.key === "Backspace") {
      e.preventDefault();
      if (digits[i]) { const n=[...digits]; n[i]=""; setDigits(n); }
      else if (i > 0) { const n=[...digits]; n[i-1]=""; setDigits(n); focusBox(i-1); }
    } else if (e.key === "ArrowLeft")  { e.preventDefault(); focusBox(i-1); }
      else if (e.key === "ArrowRight") { e.preventDefault(); focusBox(i+1); }
  };

  const handleInput = (i, e) => {
    const raw = e.target.value.replace(/\D/g, "");
    if (!raw) return;
    const chars = raw.slice(0, 6 - i).split("");
    const next  = [...digits];
    chars.forEach((ch, offset) => { next[i + offset] = ch; });
    setDigits(next);
    focusBox(Math.min(i + chars.length, 5));
  };

  const handlePaste = (e) => {
    e.preventDefault();
    const pasted = e.clipboardData.getData("text").replace(/\D/g, "").slice(0, 6);
    if (!pasted) return;
    const next = Array(6).fill("");
    pasted.split("").forEach((ch, idx) => { next[idx] = ch; });
    setDigits(next);
    focusBox(Math.min(pasted.length, 5));
  };

  return (
    <div style={s.screen}>
      <button style={s.back} onClick={onBack}>‹ Back</button>
      <h1 style={s.logo}>AnoChat</h1>
      <div style={s.section}>
        <p style={s.label}>ROOM KEY</p>
        <div style={s.otpRow}>
          {digits.map((d, i) => (
            <input key={i} ref={refs[i]}
              style={{ ...s.otpBox, borderColor: d ? WHITE : BORDER, color: WHITE }}
              type="tel" inputMode="numeric" maxLength={6} value={d}
              onChange={(e) => handleInput(i, e)}
              onKeyDown={(e) => handleKeyDown(i, e)}
              onPaste={handlePaste}
              onFocus={(e) => e.target.select()}
            />
          ))}
        </div>
      </div>
      <button
        style={{ ...s.btnPrimary, opacity: ready ? 1 : 0.4, cursor: ready ? "pointer" : "default" }}
        disabled={!ready} onClick={() => ready && onEnter(value)}
      >Enter room</button>
    </div>
  );
}

function ChatScreen({ roomKey, onLeave }) {
  const [messages,  setMessages]  = useState([]);
  const [draft,     setDraft]     = useState("");
  const [confirm,   setConfirm]   = useState(false);
  const [status,    setStatus]    = useState("connecting");
  const [userCount, setUserCount] = useState(0);
  const bottomRef  = useRef(null);
  const inputRef   = useRef(null);
  const clientRef  = useRef(null);

  // ── Connect to WebSocket on mount ──
  useEffect(() => {
    const cryptoAdapter = makeCryptoAdapter(roomKey);

    const client = connectRoom(roomKey, {
      onStatusChange: (s) => setStatus(s),
      onPresence:     (n) => setUserCount(n),
      onMessage:      (msg) => setMessages((prev) => [...prev, msg]),
      onHistory:      (history) => setMessages(history),
    }, cryptoAdapter);

    clientRef.current = client;

    return () => client.disconnect();
  }, [roomKey]);

  // ── Scroll to bottom on new messages ──
  useEffect(() => { bottomRef.current?.scrollIntoView({ behavior: "smooth" }); }, [messages]);

  const send = async () => {
    const text = draft.trim();
    if (!text) return;
    // Optimistic bubble
    setMessages((prev) => [...prev, { id: Date.now(), text, self: true, ts: new Date() }]);
    setDraft("");
    inputRef.current?.focus();
    // Send over WebSocket
    await clientRef.current?.sendMessage(text);
  };

  const handleKeyDown = (e) => {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); }
  };

  const fmt = (d) => d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

  return (
    <div style={s.chatWrap}>
      {/* Header */}
      <div style={s.chatHeader}>
        <div style={s.chatHeaderLeft}>
          <span style={s.chatLogo}>AnoChat</span>
          <span style={s.roomPill}>{roomKey}</span>
          <span style={{ ...s.statusDot, background: STATUS_COLORS[status] }} />
          <span style={s.countPill}>{userCount}</span>
        </div>
        <div style={s.chatHeaderRight}>
          <button style={s.iconBtn} title="Clear messages" onClick={() => setConfirm(true)}><TrashIcon /></button>
          <button style={s.iconBtn} title="Leave room" onClick={() => { clientRef.current?.disconnect(); onLeave(); }}><LeaveIcon /></button>
        </div>
      </div>

      {/* Confirm dialog */}
      {confirm && (
        <div style={s.overlay} onClick={() => setConfirm(false)}>
          <div style={s.dialog} onClick={(e) => e.stopPropagation()}>
            <p style={s.dialogTitle}>Clear all messages?</p>
            <p style={s.dialogSub}>This cannot be undone.</p>
            <div style={s.dialogBtns}>
              <button style={s.dialogCancel}  onClick={() => setConfirm(false)}>Cancel</button>
              <button style={s.dialogConfirm} onClick={() => { setMessages([]); setConfirm(false); }}>Clear</button>
            </div>
          </div>
        </div>
      )}

      {/* Messages */}
      <div style={s.messageArea}>
        {messages.length === 0
          ? <p style={s.empty}>{status === "connecting" ? "Connecting…" : "No messages yet."}</p>
          : messages.map((m) => (
            <div key={m.id} style={{ ...s.msgRow, justifyContent: m.self ? "flex-end" : "flex-start" }}>
              <div style={m.self ? s.bubbleSelf : s.bubbleOther}>
                <span style={s.msgText}>{m.text}</span>
                <span style={s.msgTime}>{fmt(m.ts)}</span>
              </div>
            </div>
          ))
        }
        <div ref={bottomRef} />
      </div>

      {/* Input bar */}
      <div style={s.inputBar}>
        <input ref={inputRef} style={s.msgInput} placeholder="Message"
          value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={handleKeyDown}
        />
        <button
          style={{ ...s.sendBtn, opacity: draft.trim() ? 1 : 0.35,
            background: draft.trim() ? WHITE : SURFACE,
            color:      draft.trim() ? BG    : MUTED }}
          onClick={send} disabled={!draft.trim()}
        ><SendIcon /></button>
      </div>
    </div>
  );
}

// ── App Shell ─────────────────────────────────────────────────────────────────
export default function App() {
  const [screen,  setScreen]  = useState("home");
  const [roomKey, setRoomKey] = useState("");
  const enterRoom = (key) => { setRoomKey(key); setScreen("chat"); };
  return (
    <div style={s.shell}>
      {screen === "home"   && <HomeScreen onCreateRoom={() => setScreen("create")} onJoinRoom={() => setScreen("join")} />}
      {screen === "create" && <CreateRoomScreen onBack={() => setScreen("home")} onEnter={enterRoom} />}
      {screen === "join"   && <JoinRoomScreen   onBack={() => setScreen("home")} onEnter={enterRoom} />}
      {screen === "chat"   && <ChatScreen roomKey={roomKey} onLeave={() => setScreen("home")} />}
    </div>
  );
}

// ── Icons ─────────────────────────────────────────────────────────────────────
function TrashIcon() {
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6M14 11v6"/><path d="M9 6V4h6v2"/></svg>;
}
function LeaveIcon() {
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>;
}
function SendIcon() {
  return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>;
}

// ── Styles ────────────────────────────────────────────────────────────────────
const s = {
  shell: { width:"100%", maxWidth:420, minHeight:"100dvh", margin:"0 auto", background:BG,
    fontFamily:"'SF Pro Display', -apple-system, BlinkMacSystemFont, sans-serif", display:"flex", flexDirection:"column" },
  screen: { flex:1, display:"flex", flexDirection:"column", alignItems:"center", justifyContent:"center",
    padding:"40px 20px", minHeight:"100dvh", position:"relative" },
  logo: { color:WHITE, fontSize:28, fontWeight:700, letterSpacing:"-0.5px", margin:"0 0 40px" },
  back: { position:"absolute", top:40, left:24, background:"none", border:"none", color:MUTED,
    fontSize:16, cursor:"pointer", padding:0, fontFamily:"inherit" },
  buttonGroup: { width:"100%", display:"flex", flexDirection:"column", gap:12 },
  btnPrimary: { width:"100%", padding:"15px 20px", borderRadius:14, background:WHITE, border:"none",
    color:BG, fontSize:15, fontWeight:600, cursor:"pointer", fontFamily:"inherit", letterSpacing:"-0.2px", transition:"opacity 0.15s" },
  btnOutline: { width:"100%", padding:"15px 20px", borderRadius:14, background:"transparent",
    border:`1px solid ${BORDER}`, color:MUTED, fontSize:15, fontWeight:600, cursor:"pointer", fontFamily:"inherit", letterSpacing:"-0.2px" },
  btnDark: { padding:"14px 32px", borderRadius:14, background:SURFACE, border:`1px solid ${BORDER}`,
    fontSize:15, fontWeight:500, cursor:"pointer", fontFamily:"inherit", marginTop:20, marginBottom:32, transition:"color 0.2s" },
  section: { width:"100%", display:"flex", flexDirection:"column", alignItems:"center", marginBottom:8 },
  label: { color:MUTED, fontSize:12, fontWeight:500, letterSpacing:"1.5px", margin:"0 0 20px" },
  keyRow: { display:"flex", gap:6 },
  keyBox: { width:38, height:44, borderRadius:10, background:SURFACE, border:`1px solid ${BORDER}`,
    display:"flex", alignItems:"center", justifyContent:"center", color:WHITE, fontSize:18, fontWeight:600 },
  keyFallback: { marginTop:12, color:WHITE, fontSize:18, letterSpacing:"6px", userSelect:"text", cursor:"text", fontWeight:600 },
  otpRow: { display:"flex", gap:6, marginBottom:32 },
  otpBox: { width:36, height:42, borderRadius:9, background:SURFACE, border:`1px solid ${BORDER}`,
    color:WHITE, fontSize:16, fontWeight:600, textAlign:"center", fontFamily:"inherit", outline:"none",
    caretColor:"transparent", transition:"border-color 0.15s", padding:0 },
  chatWrap: { flex:1, display:"flex", flexDirection:"column", height:"100dvh", overflow:"hidden" },
  chatHeader: { flexShrink:0, display:"flex", alignItems:"center", justifyContent:"space-between",
    padding:"14px 16px", borderBottom:`1px solid ${BORDER}`, background:BG },
  chatHeaderLeft: { display:"flex", alignItems:"center", gap:10 },
  statusDot: { width:10, height:10, borderRadius:"50%", flexShrink:0 },
  countPill: { padding:"4px 10px", borderRadius:8, border:`1px solid ${BORDER}`, color:MUTED,
    fontSize:13, fontWeight:500, minWidth:16, textAlign:"center" },
  chatLogo: { color:WHITE, fontSize:18, fontWeight:700, letterSpacing:"-0.3px" },
  roomPill: { padding:"4px 10px", borderRadius:8, border:`1px solid ${BORDER}`, color:MUTED,
    fontSize:13, fontWeight:500, letterSpacing:"1px" },
  chatHeaderRight: { display:"flex", gap:8 },
  iconBtn: { width:38, height:38, borderRadius:10, background:SURFACE, border:`1px solid ${BORDER}`,
    color:MUTED, display:"flex", alignItems:"center", justifyContent:"center", cursor:"pointer", padding:0, flexShrink:0 },
  messageArea: { flex:1, overflowY:"auto", padding:"16px", display:"flex", flexDirection:"column", gap:10 },
  empty: { color:MUTED, fontSize:15, textAlign:"center", margin:"auto" },
  msgRow: { display:"flex", width:"100%" },
  bubbleSelf: { maxWidth:"72%", background:"#2a2a2a", borderRadius:"16px 16px 4px 16px",
    padding:"10px 14px", display:"flex", flexDirection:"column", gap:4 },
  bubbleOther: { maxWidth:"72%", background:SURFACE, border:`1px solid ${BORDER}`,
    borderRadius:"16px 16px 16px 4px", padding:"10px 14px", display:"flex", flexDirection:"column", gap:4 },
  msgText: { color:WHITE, fontSize:15, lineHeight:1.45, wordBreak:"break-word" },
  msgTime: { color:MUTED, fontSize:11, alignSelf:"flex-end" },
  inputBar: { flexShrink:0, display:"flex", alignItems:"center", gap:10, padding:"12px 14px",
    borderTop:`1px solid ${BORDER}`, background:"#111" },
  msgInput: { flex:1, minWidth:0, background:SURFACE, border:`1px solid ${BORDER}`, borderRadius:24,
    padding:"12px 18px", color:WHITE, fontSize:15, fontFamily:"inherit", outline:"none" },
  sendBtn: { width:42, height:42, borderRadius:21, border:`1px solid ${BORDER}`, display:"flex",
    alignItems:"center", justifyContent:"center", cursor:"pointer", flexShrink:0, padding:0,
    transition:"opacity 0.15s, background 0.15s, color 0.15s" },
  overlay: { position:"fixed", inset:0, background:"rgba(0,0,0,0.75)", display:"flex",
    alignItems:"center", justifyContent:"center", zIndex:9999 },
  dialog: { background:"#1c1c1c", border:`1px solid ${BORDER}`, borderRadius:20,
    padding:"28px 24px 20px", width:280, display:"flex", flexDirection:"column", gap:6 },
  dialogTitle: { color:WHITE, fontSize:17, fontWeight:600, margin:0, textAlign:"center" },
  dialogSub:   { color:MUTED, fontSize:14, margin:"0 0 16px", textAlign:"center" },
  dialogBtns:  { display:"flex", gap:10 },
  dialogCancel:  { flex:1, padding:"13px", borderRadius:12, background:SURFACE,
    border:`1px solid ${BORDER}`, color:MUTED, fontSize:15, fontWeight:500, cursor:"pointer", fontFamily:"inherit" },
  dialogConfirm: { flex:1, padding:"13px", borderRadius:12, background:"#e05252", border:"none",
    color:WHITE, fontSize:15, fontWeight:600, cursor:"pointer", fontFamily:"inherit" },
};
