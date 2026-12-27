import identity from "./identity.json";
import { symbolBody } from "./symbol.mjs";

// A locked browser cannot request protected assets, including the app logo and fonts.
export const accessMark = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" aria-hidden="true">${symbolBody(identity)}</svg>`;
export const accessStyles = `
.access-screen {
  background: radial-gradient(ellipse at 50% 0%, #dbf7e9, transparent 55%), #f8f8fb;
  color: ${identity.ink};
  font: 16px/1.55 system-ui, sans-serif;
  display: grid;
  place-items: center;
  padding: 32px 16px;
}
.access-panel {
  box-sizing: border-box;
  background: white;
  border: 1px solid #e4e3ec;
  box-shadow: 0 14px 48px #2520400a, 0 2px 5px #25204004;
  border-radius: 20px;
  width: min(100%, 454px);
  min-width: 0;
  padding: clamp(22px, 5vw, 40px);
}
.access-panel * { box-sizing: border-box }
.access-brand { display:flex; align-items:center; gap:10px; font-size:21px; letter-spacing:-.7px; font-weight:700; margin-bottom:34px }
.access-brand > :first-child { width:35px; height:35px }
.access-panel h1 { color:inherit; font:650 clamp(26px,5vw,30px)/1.16 system-ui,sans-serif; letter-spacing:-.04em; margin:0 }
.access-panel p { margin:12px 0 0; color:#53556b; font-size:15px; line-height:1.6 }
.access-panel [role=alert] { color:#a0243c; font-size:14px }
.access-panel .access-submit, .access-panel .access-back {
  display:flex; align-items:center; justify-content:center; gap:10px;
  width:100%; padding:12px 14px; margin:24px 0 0; border:0; border-radius:10px;
  cursor:pointer; text-decoration:none; font:600 15px/1.4 system-ui,sans-serif;
  background:${identity.primary}; color:white;
}
.access-panel .access-submit:hover { background:#004d3f }
.access-panel .access-back { background:transparent; color:#00624e; margin:8px 0 -8px }
.access-panel .access-back:hover { background:#eff9f5 }
.access-panel :is(input,button,a):focus-visible { outline:3px solid #289875; outline-offset:3px }
.access-panel .access-note { font-size:13px; border-top:1px solid #ecebf1; padding-top:18px; margin-top:24px }
.access-note a { color:#00624e }
`;
