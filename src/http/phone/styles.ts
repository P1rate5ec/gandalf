/** The test phone's stylesheet, in the inspection UI's dark violet language. */
export const PHONE_CSS = `
:root{color-scheme:dark;--bg:#07070B;--ink:#121218;--steel:#1C1C24;--slate:#2A2A36;--haze:#6B6B78;--mist:#A1A1B0;--bone:#F5F5F7;--body:#D0D0D8;--pulse:#E4F57A;--violet:#8B7CFF;--violet-deep:#6D4AFF;--ember:#FB923C;--danger:#F87171;--line:rgba(255,255,255,.09);--sans:Inter,"SF Pro Text",system-ui,-apple-system,"Segoe UI",sans-serif;--mono:"JetBrains Mono","SF Mono",ui-monospace,Menlo,monospace}
*{box-sizing:border-box}
[hidden]{display:none!important}
html,body{margin:0;min-height:100%}
body{background:radial-gradient(900px 600px at 18% -8%,rgba(109,74,255,.26),transparent 62%),radial-gradient(700px 500px at 96% 4%,rgba(228,245,122,.07),transparent 60%),var(--bg);color:var(--body);font:15px/1.5 var(--sans);display:flex;flex-direction:column;min-height:100vh}
p,h1,ol,ul{margin:0;padding:0}
h1{font-size:24px;line-height:1.2;color:var(--bone);letter-spacing:-.02em;font-weight:640;text-wrap:balance}
button,input{font:inherit;color:inherit}
button{cursor:pointer}
button:disabled,input:disabled{opacity:.45;cursor:not-allowed}
:focus-visible{outline:2px solid var(--violet);outline-offset:2px}
.bar{display:flex;justify-content:space-between;align-items:center;gap:16px;padding:16px 24px;flex-wrap:wrap}
.brand{display:flex;gap:12px;align-items:center;color:var(--bone)}
.brand small{display:block;color:var(--mist);font-size:12px}
.mark{width:30px;height:30px;border-radius:9px;background:linear-gradient(140deg,var(--violet),var(--violet-deep));box-shadow:0 0 24px rgba(109,74,255,.6)}
.meta{display:flex;gap:8px;flex-wrap:wrap}
.pill{border:1px solid var(--line);border-radius:99px;padding:4px 12px;font-size:12px;color:var(--mist);background:rgba(255,255,255,.03);text-decoration:none;font-family:var(--mono)}
.pill.link{color:var(--bone);border-color:rgba(139,124,255,.5)}
.grid{display:grid;grid-template-columns:minmax(300px,380px) minmax(320px,1fr) minmax(300px,380px);gap:16px;padding:0 24px 24px;flex:1;min-height:0;align-items:stretch}
.card{background:linear-gradient(168deg,rgba(255,255,255,.05),rgba(255,255,255,.01) 40%,transparent 70%),rgba(16,16,25,.82);border:1px solid var(--line);border-radius:18px;padding:20px;min-width:0;box-shadow:inset 0 1px 0 rgba(255,255,255,.06),0 24px 60px -24px rgba(0,0,0,.8)}
.eyebrow{font:600 11px/1 var(--mono);letter-spacing:.12em;text-transform:uppercase;color:var(--mist)}
.head{display:flex;justify-content:space-between;align-items:center;gap:12px;margin-bottom:12px}
.stat{display:flex;gap:8px;align-items:center;font-size:12px;color:var(--mist)}
.stat b{font-family:var(--mono);color:var(--bone)}
.stat b.urgent{color:#1b0606;background:var(--danger);border-radius:99px;padding:2px 10px;font-size:11px;letter-spacing:.08em}
.phone{display:flex;flex-direction:column;align-items:center;text-align:center;gap:10px}
.sub{color:var(--mist);font-family:var(--mono);font-size:13px}.dot{padding:0 8px}
.orb{position:relative;width:min(280px,78vw);aspect-ratio:1;border:0;background:none;display:grid;place-items:center;margin:2px 0}
.orb canvas{position:absolute;inset:0;width:100%;height:100%}
.orb span{position:relative;width:54%;aspect-ratio:1;border-radius:50%;display:grid;place-items:center;padding:12px;background:radial-gradient(circle at 34% 26%,#b7abff,var(--violet-deep) 58%,#2a157f);color:#fff;font-weight:640;box-shadow:0 18px 60px -10px rgba(109,74,255,.75),inset 0 2px 0 rgba(255,255,255,.35);transition:transform .25s}
.orb:hover span{transform:scale(1.03)}
body[data-state=listening] .orb span,body[data-state=hearing] .orb span{background:radial-gradient(circle at 34% 26%,#f6ffc4,#c6d94a 58%,#6b7a12);color:#171a04;box-shadow:0 18px 60px -12px rgba(228,245,122,.5),inset 0 2px 0 rgba(255,255,255,.4)}
body[data-state=transfer] .orb span{background:radial-gradient(circle at 34% 26%,#ffd1a6,var(--ember) 58%,#8a3b06);color:#1f0c00}
body[data-state=thinking] .orb span,body[data-state=dialing] .orb span{filter:saturate(.5) brightness(.8)}
.live{min-height:4.5em;max-width:34ch;color:var(--bone);font-size:16px;text-wrap:balance}
.controls,.row{display:flex;gap:8px;flex-wrap:wrap;justify-content:center}
.ghost,.danger,.primary{border:1px solid var(--line);background:rgba(255,255,255,.04);border-radius:10px;padding:9px 16px;color:var(--bone)}
.ghost:hover:not(:disabled){background:rgba(255,255,255,.09)}
.small{padding:4px 10px;font-size:12px;border-radius:8px}
.danger{border-color:rgba(248,113,113,.45);color:#ffc9c9}.danger:hover:not(:disabled){background:rgba(248,113,113,.16)}
.primary{background:var(--violet-deep);border-color:transparent;color:#fff;font-weight:600}
.keys{display:grid;grid-template-columns:repeat(3,64px);gap:8px;margin-top:4px;padding:10px;border-radius:14px}
.keys.asked{box-shadow:0 0 0 2px var(--pulse)}
.keys button{height:52px;border-radius:14px;border:1px solid var(--line);background:var(--steel);color:var(--bone);line-height:1.1}
.keys b{display:block;font-size:18px}.keys small{font-size:9px;color:var(--mist);letter-spacing:.1em}
.check{font-size:13px;color:var(--mist);display:flex;gap:8px;align-items:center}
.check input{accent-color:var(--violet-deep)}
.transfer{border:1px solid rgba(251,146,60,.4);background:rgba(251,146,60,.09);border-radius:14px;padding:14px;display:grid;gap:12px}
.talk{display:flex;flex-direction:column;height:calc(100vh - 110px);min-height:420px}
.log{list-style:none;flex:1;overflow-y:auto;display:flex;flex-direction:column;gap:12px;padding:4px 4px 16px}
.empty{color:var(--mist);font-size:14px}
.turn{max-width:82%;display:grid;gap:4px}
.turn p{padding:11px 15px;border-radius:16px;overflow-wrap:anywhere}
.who{font:600 11px/1 var(--mono);color:var(--mist)}
.turn .note{color:var(--mist);font:11px/1.4 var(--mono)}
.turn.ai p{background:linear-gradient(160deg,rgba(139,124,255,.24),rgba(109,74,255,.1));border:1px solid rgba(139,124,255,.28);border-top-left-radius:5px;color:var(--bone)}
.turn.caller{align-self:flex-end;justify-items:end}
.turn.caller p{background:var(--slate);border-top-right-radius:5px;color:var(--bone)}
.turn.note{align-self:center;max-width:100%;text-align:center}
.turn.note p{padding:4px 12px;font-size:12px;color:var(--mist);background:none}
.turn.cut p{border-style:dashed}.turn.cut .who::after{content:" · cut off";color:var(--ember)}
.say{display:flex;gap:8px}
.say input,.note input,input.note{flex:1;min-width:0;background:var(--ink);border:1px solid var(--line);border-radius:10px;padding:10px 14px;color:var(--bone)}
input.note{padding:4px 10px;font-size:12px;border-radius:8px}
::placeholder{color:#85859a}
.side{display:flex;flex-direction:column;gap:16px;height:calc(100vh - 110px);min-height:420px;min-width:0}
.record{flex:1 1 55%;overflow-y:auto}.plan{flex:1 1 45%;overflow-y:auto}
.rec{border-top:1px solid var(--line);padding:12px 0;display:grid;gap:5px}
.rec:first-child{border-top:0;padding-top:0}
.rec-t{font-weight:640;color:var(--bone);font-size:14px}
.rec.good .rec-t{color:var(--pulse)}
.fact{display:grid;grid-template-columns:84px 1fr auto;gap:8px;font-size:13px;align-items:baseline}
.fact span{color:var(--mist)}.fact b{font-weight:500;color:var(--body);overflow-wrap:anywhere}
.fact i{font:10px/1.6 var(--mono);border-radius:99px;padding:0 8px}
.fact .ok{color:var(--pulse);background:rgba(228,245,122,.12)}.fact .wait{color:var(--ember);background:rgba(251,146,60,.12)}
.tools{list-style:none;display:grid;gap:3px;font-size:13px}
.tools li::before{content:"✓";color:var(--pulse);margin-right:8px}
.tools li.refused::before{content:"–";color:var(--ember)}.tools li.error::before{content:"!";color:var(--danger)}
.sum{font-size:13px}
.cases{list-style:none;display:grid;gap:2px}
.cases summary{cursor:pointer;display:flex;gap:10px;align-items:center;padding:7px 6px;border-radius:8px;font-size:14px;color:var(--bone);list-style:none}
.cases summary::-webkit-details-marker{display:none}
.cases summary:hover{background:rgba(255,255,255,.04)}
.tick{width:14px;height:14px;border-radius:50%;border:1.5px solid var(--haze);flex:none}
[data-result=pass] .tick{background:var(--pulse);border-color:var(--pulse)}
[data-result=fail] .tick{background:var(--danger);border-color:var(--danger)}
.cases details[open]{padding-bottom:10px}
.cases details>p{padding:0 6px 6px 30px;font-size:13px}
.cases .row{padding-left:30px;justify-content:flex-start}
.sayit{color:var(--bone)}.want{color:var(--mist)}.want b{color:var(--body)}
@media (max-width:1180px){.grid{grid-template-columns:minmax(290px,360px) 1fr}.side{grid-column:1/-1;height:auto;flex-direction:row}.side .card{flex:1 1 0;max-height:420px}.talk{height:auto;min-height:560px}}
@media (max-width:760px){.grid{grid-template-columns:1fr;padding:0 12px 16px}.bar{padding:12px}.side{flex-direction:column}.talk{min-height:420px}}
@media (prefers-reduced-motion:reduce){*{transition:none!important}}
`;
