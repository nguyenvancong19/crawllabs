import {spawn} from "node:child_process";
import {fileURLToPath} from "node:url";
import {existsSync} from "node:fs";
const root=fileURLToPath(new URL("../",import.meta.url));
if(!existsSync(new URL("../.env",import.meta.url))){
  console.error("Chạy pnpm run setup trước khi khởi động.");process.exit(1);
}
const commands=[
  ["--filter","@sourcinghub/api","dev"],
  ["--filter","@sourcinghub/worker","start"],
  ["--filter","sourcinghub-web","dev"],
];
const children=[];
let stopping=false;
function stop(code){
  if(stopping)return;stopping=true;
  for(const child of children)child.kill("SIGTERM");
  setTimeout(()=>{for(const child of children)child.kill("SIGKILL");},4000).unref();
  process.exitCode=code;
}
for(const args of commands){
  // Node runs pnpm's own entry point, including on Windows, without a shell.
  const child=spawn(process.execPath,[process.env.npm_execpath,...args],{cwd:root,stdio:"inherit",env:process.env});
  children.push(child);
  child.on("error",error=>{console.error(error.message);stop(1);});
  child.on("exit",code=>{if(!stopping)stop(code??1);});
}
process.on("SIGINT",()=>stop(0));
process.on("SIGTERM",()=>stop(0));
