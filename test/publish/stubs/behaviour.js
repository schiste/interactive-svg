// Stand-in for assets/behaviour.js, used only while that module is absent.
export const readBehaviour = async (svgText) => (/data-isvg-version/.test(svgText) ? {} : null);

export function buildDocument(svgText) {
  const doc = new DOMParser().parseFromString(svgText, 'image/svg+xml');
  const code = doc.querySelector('metadata[data-isvg-version]').textContent;
  return `<!DOCTYPE html><style>html,body{margin:0;height:100%}svg{display:block;width:100%;height:100%}</style>${
    new XMLSerializer().serializeToString(doc)}<script>${code}</script>`;
}
