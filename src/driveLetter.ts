// A Windows drive letter comes in either case: `uri.fsPath` and `Uri.toString()` lowercase it (`c:\work`,
// `file:///c%3A/work`), while a path or a URI built by something else keeps its own (`C:\work`,
// `file:///C:/work`), and a raw comparison never matches the two. One rule for every place that compares
// them, with no Node import, so a webview and the web build can use it too (#220, #223).

/** `s` with a leading drive letter lowercased (`C:\work` → `c:\work`); anything else as it was. */
export function lowerDriveLetter(s: string): string {
  return s.replace(/^([A-Za-z]):/, (_m, d: string) => `${d.toLowerCase()}:`);
}
