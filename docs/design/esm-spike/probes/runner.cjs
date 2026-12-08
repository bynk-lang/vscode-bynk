const vscode=require("vscode"),fs=require("fs");
// Run inside the host: activates each probe and records what it wrote.
exports.run = async () => {
  const out = {};
  for (const id of ["a","b","c","d","e","f"]) {
    const ext = vscode.extensions.getExtension("spike."+id);
    try { await ext.activate(); out[id]={activated:ext.isActive}; } catch(e){ out[id]={err:String(e&&e.stack||e).slice(0,400)}; }
  }
  fs.writeFileSync(process.env.PROBE_OUT+"/runner.json", JSON.stringify({version:vscode.version,out},null,1));
};
