const fs=require("fs");
exports.activate = () => { let r={}; try { r.reqEsm = typeof require("./m.mjs").x; } catch(e){ r.reqEsmErr = String(e.code||e); } fs.writeFileSync(process.env.PROBE_OUT+"/e.json", JSON.stringify(r)); };
