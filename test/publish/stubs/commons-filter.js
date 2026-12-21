// Stand-in for assets/commons-filter.js, used only while that module is absent.
export const checkSvg = (svgText) => (/<script/i.test(svgText) ? [{ code: 'script', message: 'The file contains a script.' }] : []);
