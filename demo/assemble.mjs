// Trims each clip's blank lead-in, normalises it to 1080p30 H.264, then concatenates. Usage: node assemble.mjs out
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const dir = path.resolve(process.argv[2] || "out");
const FF = process.env.FFMPEG || "ffmpeg";
const clips = JSON.parse(fs.readFileSync(path.join(dir, "clips.json"), "utf8"));
const parts = [];
for (const [i, c] of clips.entries()) {
  const out = path.join(dir, `part-${String(i).padStart(2, "0")}.mp4`);
  execFileSync(FF, [
    "-y", "-loglevel", "error", "-ss", String(Math.max(0, c.trim - 0.1)), "-i", c.file,
    "-vf", "crop=1280:720:0:0,scale=1920:1080:flags=lanczos,fps=30,format=yuv420p,fade=t=in:st=0:d=0.25",
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-an", out,
  ]);
  parts.push(out);
}
fs.writeFileSync(path.join(dir, "list.txt"), parts.map((p) => `file '${p}'`).join("\n"));
const final = path.join(dir, "plumbline-demo.mp4");
execFileSync(FF, ["-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", path.join(dir, "list.txt"),
  "-c", "copy", "-movflags", "+faststart", final]);
const dur = execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", final]).toString().trim();
console.log("wrote", final, Number(dur).toFixed(1) + "s");
