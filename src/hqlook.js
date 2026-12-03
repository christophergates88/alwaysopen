// The look of Always Open HQ (Dec 2 2026): the same night-and-neon brand as the site and the client app, instead of the
// plain paper page. Styles only: nothing here changes what the page says or does. It goes last in the page's <style>,
// so it wins over the older rules by order.
export const HQ_FONTS = '<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>' +
  '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Archivo:wdth,wght@75..125,500..900&family=Instrument+Sans:wght@400;500;600;700&family=DM+Mono:wght@400;500&display=swap">' +
  '<meta name="theme-color" content="#0C0F16">';

const MARK = "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' rx='15' fill='%23E8382B'/%3E%3Cpath d='M47.6 23A18 18 0 1 0 50 32' fill='none' stroke='%23fff' stroke-width='7' stroke-linecap='round'/%3E%3Ccircle cx='32' cy='32' r='6.5' fill='%23fff'/%3E%3C/svg%3E\")";

export const HQ_NIGHT = [
  // one look, day or night: the brand is the night
  ':root{color-scheme:dark;--plane:#0C0F16;--paper:#141925;--soft:#1B2231;--ink:#EEF0F4;--slate:#A3ACBF;--mute:#6F7890;--line:#252D3F;--axis:#343D54;',
  '--s1:#5B9BFF;--s2:#FF7A59;--good:#1FA971;--warnc:#F5B83D;--crit:#E5484D;--ok:#5CC9A4;--warn:#F2C46B;--hot:#FF6A5E;--sign:#FF5A4D;--on-sign:#1A0605;',
  '--h1:#12233F;--h2:#183761;--h3:#215092;--h4:#3F7FDB;--h5:#9CC3FF;--hd:#fff;--hl:#0B0B0B;',
  '--display:"Archivo","Arial Narrow",Arial,sans-serif;--body:"Instrument Sans",system-ui,-apple-system,sans-serif;--mono:"DM Mono",ui-monospace,Menlo,monospace}',
  '.hm .h1,.hm .h2,.hm .h3,.hm .h4{color:#fff}.hm .h5{color:#0B0B0B}',
  'body{font-family:var(--body);font-size:15.5px;background:radial-gradient(900px 420px at 85% -80px,rgba(255,90,77,.16),transparent 70%),radial-gradient(700px 380px at -10% 10%,rgba(91,155,255,.07),transparent 70%),var(--plane);background-attachment:fixed;-webkit-font-smoothing:antialiased}',
  'main{padding:0 14px 96px}',
  // the top bar: the mark, the name, glass
  '.top{background:rgba(12,15,22,.82);-webkit-backdrop-filter:saturate(1.4) blur(14px);backdrop-filter:saturate(1.4) blur(14px);margin:0 -14px;padding:12px 14px 0;border-bottom:1px solid var(--line)}',
  '.top .r1{align-items:center}h1{font-family:var(--display);font-stretch:112%;font-size:19px;font-weight:800;letter-spacing:-.015em;display:flex;align-items:center;gap:9px;white-space:nowrap}',
  'h1::before{content:"";width:30px;height:30px;flex:none;border-radius:8px;background:' + MARK + ' center/cover;box-shadow:0 0 14px rgba(255,90,77,.45)}',
  '.top .asof{font-family:var(--mono);font-size:0;color:var(--mute)}@media(min-width:520px){.top .asof{font-size:11.5px;letter-spacing:.02em}}.top .asof a{color:var(--ink);text-decoration:none;border:1px solid var(--line);border-radius:99px;padding:5px 10px;margin-left:4px;background:var(--paper);font-family:var(--body);font-size:12.5px}',
  '.jump{gap:7px;padding:10px 0}.jump a{background:var(--paper);border-color:var(--line);color:var(--slate);min-height:38px;padding:7px 13px}.jump a:first-child{color:var(--ink);border-color:rgba(255,90,77,.55);box-shadow:0 0 0 1px rgba(255,90,77,.18),0 0 12px rgba(255,90,77,.18)}',
  '.jump a b{background:var(--sign);color:var(--on-sign);font-weight:800}',
  // section names: a small sign, not a grey label
  'h2{font-family:var(--mono);font-weight:500;font-size:12px;letter-spacing:.16em;color:var(--slate);margin:34px 0 12px;align-items:center}h2::before{content:"";width:8px;height:8px;border-radius:2px;background:var(--sign);box-shadow:0 0 8px var(--sign);flex:none}h2 small{font-family:var(--body);color:var(--mute)}',
  '.bd h2::before,.dr0 h2::before{display:none}',
  // the tiles: big numbers, a colored edge that says how it is going
  '.kps{grid-template-columns:repeat(auto-fill,minmax(158px,1fr));gap:10px;margin-top:16px}',
  '.kp{position:relative;overflow:hidden;border-radius:16px;padding:14px 14px 13px;background:linear-gradient(180deg,#171D2B,#131824);border-color:var(--line);box-shadow:0 1px 0 rgba(255,255,255,.03) inset,0 8px 22px rgba(0,0,0,.28);transition:transform .15s,border-color .15s}',
  '.kp::before{content:"";position:absolute;left:0;top:0;bottom:0;width:3px;background:var(--axis)}.kp:has(.st.ok)::before{background:var(--good)}.kp:has(.st.warn)::before{background:var(--warnc)}.kp:has(.st.bad)::before{background:var(--crit);box-shadow:0 0 12px var(--crit)}',
  '.kp:active{transform:scale(.985)}@media(hover:hover){.kp:hover{border-color:var(--axis);transform:translateY(-1px)}}',
  '.kp .kl{font-family:var(--mono);font-size:11px;font-weight:500;letter-spacing:.09em;text-transform:uppercase;color:var(--mute)}',
  '.kp b{font-family:var(--display);font-stretch:108%;font-size:34px;font-weight:800;letter-spacing:-.02em;line-height:1.08;margin:3px 0 2px;font-variant-numeric:tabular-nums}.kp:has(.st.bad) b{color:#FF8A80}.kp:has(.st.warn) b{color:#FFD27A}',
  '.kp small{color:var(--slate);font-size:12.5px}.kp .st{font-size:12.5px;font-weight:600;color:var(--ink)}',
  '.st i{width:17px;height:17px}.st.warn i,.sq.warn i{color:#1A1203}',
  // what needs him
  '.big{font-family:var(--display);font-stretch:110%;font-size:30px;font-weight:800;letter-spacing:-.02em;line-height:1.1;margin-bottom:6px}.big.clear{color:var(--ok)}.lead{font-size:14.5px;max-width:60ch}',
  '.tally{border-radius:16px;border-color:var(--line);background:var(--paper);box-shadow:0 8px 22px rgba(0,0,0,.25)}.tally .t{min-height:56px;padding:9px 14px}.tally a.t{background:linear-gradient(90deg,rgba(255,90,77,.10),transparent 70%),var(--paper);font-size:15.5px}',
  '.tally a.t .n{background:var(--sign);border-color:var(--sign);color:var(--on-sign);font-family:var(--display);font-weight:800;font-size:16px;box-shadow:0 0 12px rgba(255,90,77,.4)}.tally .n{border-color:var(--line);color:var(--ok);background:rgba(92,201,164,.08)}.tally .go{color:var(--hot);font-weight:600;font-size:13px}',
  // cards, panels, tables
  '.pn,.it,details.look,a.look,.none{border-radius:16px;border-color:var(--line);background:var(--paper)}.pn,.it{box-shadow:0 8px 22px rgba(0,0,0,.22)}.pn{padding:16px}.it{padding:16px}',
  '.pn h3{font-family:var(--display);font-stretch:106%;font-size:16.5px;font-weight:700;letter-spacing:-.01em}.it b{font-family:var(--display);font-stretch:106%;font-size:17.5px;font-weight:700;letter-spacing:-.01em}.it .sub b,.tb b,.kv b{font-family:var(--body)}',
  '.bd .it{background:var(--soft)}.none{border-style:dashed;background:transparent}',
  '.tb th{font-family:var(--mono);font-weight:500;font-size:10.5px;letter-spacing:.08em;text-transform:uppercase;color:var(--mute);border-bottom-color:var(--axis)}.tb td{border-bottom-color:var(--line)}.tb tbody tr:hover td{background:rgba(255,255,255,.02)}',
  '.dr th{font-family:var(--mono);font-weight:500;font-size:10.5px;letter-spacing:.08em;text-transform:uppercase;color:var(--mute)}.dr tr.call i{background:rgba(229,72,77,.18);color:#FF8A80}.dr tr.watch i{background:rgba(245,184,61,.16);color:#FFD27A}',
  '.tag{background:var(--soft);border-color:var(--line)}.tag.ok{border-color:rgba(92,201,164,.35);background:rgba(92,201,164,.08)}.tag.warn{border-color:rgba(242,196,107,.35);background:rgba(242,196,107,.08)}.tag.hot{border-color:rgba(255,106,94,.4);background:rgba(255,106,94,.09)}',
  // talking with a client
  '.m{border-radius:16px 16px 16px 5px;background:var(--soft);border-color:var(--line);padding:10px 13px}.m.out{border-radius:16px 16px 5px 16px;background:rgba(91,155,255,.10);border-color:rgba(91,155,255,.28)}.m small{color:var(--mute)}',
  '.words{background:#0F131C;border-color:var(--line);border-left:3px solid var(--sign);border-radius:12px}',
  'textarea,input.note,select.note{background:#0F131C;border-color:var(--axis);border-radius:12px;font-size:16px}textarea:focus,input.note:focus,select.note:focus{outline:0;border-color:var(--sign);box-shadow:0 0 0 3px rgba(255,90,77,.2)}::placeholder{color:var(--mute)}',
  // buttons: the red one is the one to press
  'button,a.btn{border-radius:12px;background:var(--soft);border-color:var(--axis);font-weight:600;transition:transform .1s,filter .15s}button:active,a.btn:active{transform:scale(.97)}',
  'button.go,a.btn.go{background:linear-gradient(180deg,#FF6A5E,#F04A3C);border-color:#FF6A5E;color:#1A0605;font-weight:700;box-shadow:0 6px 18px rgba(255,90,77,.28)}@media(hover:hover){button:hover,a.btn:hover{filter:brightness(1.12)}}',
  '.tb button{border-radius:9px}',
  'details.look>summary{min-height:54px;padding:10px 16px;font-size:15.5px}details.look>summary::after{color:var(--hot);font-size:22px}details.look[open]{border-color:var(--axis)}a.look{min-height:54px;padding:10px 16px}a.look::after{color:var(--hot)}',
  '.kv{border-top-color:var(--line)}.jobs li{border-bottom-color:var(--line)}.hr .ht{background:var(--soft)}.cp .dot{box-shadow:0 0 0 2px var(--paper),0 0 10px var(--s1)}',
  '#tip{background:#EEF0F4;color:#0C0F16}:focus-visible{outline:2px solid var(--sign);outline-offset:2px}[data-tip]:focus-visible{outline-color:var(--sign)}',
  // the Easy Button and the walk-in list, as the two doors at the top
  '.ezb{margin:16px 0 0;border-radius:20px;padding:16px 18px;background:radial-gradient(420px 160px at 0% 50%,rgba(255,90,77,.28),transparent 70%),#140809}.ezb b{font-family:var(--display);font-stretch:110%;font-size:23px;font-weight:800;letter-spacing:-.01em}.ezb .o{font-family:var(--display)}',
  '.ezb+p{margin:10px 0 0!important}.ezb+p a{display:block;text-wrap:balance;padding:14px 16px;border-radius:16px;border:1px solid var(--line);background:var(--paper);color:var(--ink)!important;text-decoration:none;text-align:left;font-weight:600!important}',
  '@media(min-width:900px){main{padding:0 28px 96px}.top{margin:0 -28px;padding:14px 28px 0}h1{font-size:24px}.kp b{font-size:38px}.big{font-size:36px}}',
  '@media(prefers-reduced-motion:reduce){*{transition:none!important}}'
].join('');
