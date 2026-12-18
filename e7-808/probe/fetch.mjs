const API=process.env.ST_URL+"/api/acp";const h={authorization:`Bearer ${process.env.ST_TOKEN}`};
import fs from "node:fs";
const out=[];
for(let i=1;i<=815;i++){const r=await fetch(`${API}/tasks/${i}`,{headers:h});if(r.status!==200){continue;}out.push(await r.json());}
fs.writeFileSync("data/tasks.json",JSON.stringify(out));console.log(out.length);
