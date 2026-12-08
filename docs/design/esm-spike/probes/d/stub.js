const fs=require("fs");
let core;
exports.activate = async (ctx) => { try { core = await import("./core.mjs"); await core.activate(ctx); } catch(e){ fs.writeFileSync(process.env.PROBE_OUT+"/d.json", JSON.stringify({ok:false,err:String(e&&e.stack||e)})); } };
