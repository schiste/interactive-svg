// Stand-in for assets/behaviour.js, used only while that module is absent.
export function buildDocument(svgText) {
  const doc = new DOMParser().parseFromString(svgText, 'image/svg+xml');
  const code = doc.getElementsByTagNameNS('https://interactive-svg.toolforge.org/ns/1', 'behaviour')[0].textContent;
  return `<!DOCTYPE html><style>html,body{margin:0;height:100%}svg{width:100%;height:100%}</style>${
    new XMLSerializer().serializeToString(doc)}<script>${code}</script>`;
}
