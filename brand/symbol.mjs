/** Keep the static app mark and the self-contained sign-in pages identical. */
export function symbolBody(identity) {
  return `<defs>
<linearGradient id="a" x2=".84" y2=".7"><stop stop-color="#9e70ff"/><stop offset=".59" stop-color="#673af2"/><stop offset="1" stop-color="#4f20d0"/></linearGradient>
<linearGradient id="b" x1=".86" y1=".82" x2=".18" y2=".22"><stop stop-color="#b678ff"/><stop offset="1" stop-color="#8438ed"/></linearGradient>
<radialGradient id="c"><stop stop-color="#1b0b63"/><stop offset="1" stop-color="#4315b8"/></radialGradient>
</defs><path fill="url(#c)" fill-rule="evenodd" d="${identity.symbolPaths[0]}"/>
<path fill="url(#a)" d="${identity.symbolPaths[1]}"/>
<path fill="url(#b)" d="${identity.symbolPaths[2]}"/>`;
}
