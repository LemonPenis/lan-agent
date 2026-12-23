import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {isAbsolute,join,extname,delimiter} from 'node:path';
import {existsSync,statSync} from 'node:fs';

const run=promisify(execFile);
function tools(){
  const dirs=[join(process.env.ProgramFiles||'C:\\Program Files','FFmpeg'),...(process.env.PATH||'').split(delimiter)];
  for(const dir of dirs){
    if(!isAbsolute(dir))continue;
    const exe=join(dir,'ffmpeg.exe'),probe=join(dir,'ffprobe.exe');
    if(existsSync(exe)&&existsSync(probe))return {exe,probe};
  }
  throw Error('视频取帧需要操控端安装 FFmpeg 和 FFprobe。安装后重启窗口。');
}
// Decode only an explicitly selected local container on the sending device.
// No URLs, playlists or remote media paths are passed to either program.
export async function sampleVideo(file,signal){
  const format={'.mp4':'mov','.m4v':'mov','.mov':'mov','.mkv':'matroska','.webm':'matroska','.avi':'avi'}[extname(file).toLowerCase()];
  if(!format||!isAbsolute(file)||/^[/\\]{2}/.test(file)||!statSync(file).isFile())throw Error('请选择本地视频文件。');
  const {exe,probe}=tools();
  const input=['-v','error','-protocol_whitelist','file','-f',format];
  const opts={signal,encoding:'buffer',timeout:18000,windowsHide:true,maxBuffer:1200000};
  try{
    const {stdout}=await run(probe,[...input,'-show_entries','format=duration','-of','csv=p=0',file],opts);
    const duration=Number(stdout.toString().trim());
    if(!Number.isFinite(duration)||duration<=0||duration>86400)throw Error();
    const frames=[],count=Math.min(8,Math.max(1,Math.ceil(duration*2)));
    for(let i=0;i<count;i++){
      const seconds=Number((duration*i/count).toFixed(3));
      const {stdout:buf}=await run(exe,['-nostdin',...input,'-ss',String(seconds),'-i',file,
        '-map','0:v:0','-an','-sn','-frames:v','1','-vf','scale=960:960:force_original_aspect_ratio=decrease',
        '-q:v','6','-c:v','mjpeg','-f','image2pipe','pipe:1'],opts);
      if(buf.length)frames.push({seconds,jpeg:buf.toString('base64')});
    }
    if(!frames.length)throw Error();
    return {frames,duration};
  }catch{throw Error(signal?.aborted?'已取消视频处理。':'无法从此视频提取画面，请检查格式或改用 MP4 文件。');}
}
