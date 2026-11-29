import {mkdir,readFile,writeFile,rename,realpath,lstat,rm} from 'node:fs/promises';
import {join,relative} from 'node:path';
import {CLIP_ID} from './editing-brief.mjs';
import {run,clipSrt} from './core.mjs';
import {mediaSettings,prepareAudio,probeSource} from './audio.mjs';
import {LICENSED_BACKGROUNDS,chooseBatchMusic} from './music-library.mjs';
import {mediaProgress} from './progress.mjs';
import {throwIfCancelled} from './cancellation.mjs';

export function compilationSelection(parent,input) {
  if(parent.status!=='ready'||parent.editing||parent.publishing)throw new Error('Wait until the source project is ready.');
  const ids=input.clipIds;
  if(!Array.isArray(ids)||ids.length<2||ids.length>10||new Set(ids).size!==ids.length||ids.some(id=>!CLIP_ID.test(id)))throw new Error('Choose 2–10 different generated clips in the order you want.');
  const clips=ids.map(id=>parent.clips.find(clip=>clip.id===id&&clip.url));
  if(clips.some(clip=>!clip||!Number.isFinite(clip.start)||!Number.isFinite(clip.end)||clip.end<=clip.start))throw new Error('A selected clip is not ready.');
  const duration=clips.reduce((sum,clip)=>sum+clip.end-clip.start,0);
  if(duration>900)throw new Error('Keep a compilation under 15 minutes.');
  const music=input.music||'keep';if(!['keep','none',...LICENSED_BACKGROUNDS].includes(music))throw new Error('Choose a supported compilation soundtrack.');
  return {clips:structuredClone(clips),duration,music,title:String(input.title||'New compilation').replace(/[<>\r\n\x00-\x1f]/g,' ').replace(/\s+/g,' ').trim().slice(0,100)||'New compilation'};
}
export function compilationCues(cues,clips) {
  let offset=0;const output=[];
  for(const clip of clips){for(const cue of cues.filter(cue=>cue.end>clip.start&&cue.start<clip.end)){
    const start=Math.max(clip.start,cue.start),end=Math.min(clip.end,cue.end);
    output.push({...cue,start:start-clip.start+offset,end:end-clip.start+offset,...(cue.words?{words:cue.words.filter(word=>word.end>clip.start&&word.start<clip.end).map(word=>({...word,start:Math.max(clip.start,word.start)-clip.start+offset,end:Math.min(clip.end,word.end)-clip.start+offset}))}:{})});
  }offset+=clip.end-clip.start;}
  return output;
}
// Only generated filenames enter FFmpeg's concat file. Parent exports are never replaced.
export async function buildCompilation({job,parent,parentDir,dir,ffmpeg,report=()=>{},execute=run,mix=prepareAudio,probe=probeSource}) {
  const ids=job.compilation.clipIds,clips=ids.map(id=>parent.clips.find(clip=>clip.id===id));
  compilationSelection({...parent,editing:false},{clipIds:ids,music:job.compilation.music});
  const original=join(parentDir,'source.mp4'),sourceInfo=await probe(ffmpeg,original);
  const cues=JSON.parse(await readFile(join(parentDir,'cues.json'),'utf8')),outCues=compilationCues(cues,clips),work=join(dir,'compilation-parts');await mkdir(work,{recursive:true});
  const size=job.aspect==='9:16'?'1080:1920':job.aspect==='1:1'?'1080:1080':'1920:1080';
  report('import',{state:'running',percent:0,message:'Saving the selected edits into this compilation'});
  const tracks=new Set(),palette=chooseBatchMusic(clips,{previous:clips.map(clip=>clip.audio?.musicTrack)});let duration=0;
  for(const [index,clip]of clips.entries()){
    throwIfCancelled();const length=clip.end-clip.start,partDir=join(work,'part-'+(index+1));await mkdir(partDir,{recursive:true});
    const part='part-'+(index+1)+'.mp4',base='base-'+(index+1)+'.mp4',keep=job.compilation.music==='keep';
    const background=job.compilation.music==='kevin_comedy'?palette[index]?.id||'none':keep?'none':job.compilation.music;
    report('audio',{state:'running',percent:index/clips.length*100,message:'Preparing compilation sound '+(index+1)+'/'+clips.length});
    const audio=await mix({ffmpeg,source:original,dir:partDir,clip:{...clip,id:'clip-1'},settings:mediaSettings({background,effects:'none',sourceVolume:1,musicVolume:.18,normalize:!keep}),hasAudio:sourceInfo.hasAudio,onProgress:value=>report('audio',{...value,percent:(index+(value.percent||0)/100)/clips.length*100,state:'running',message:'Part '+(index+1)+': '+value.message})});
    if(audio.musicTrack)tracks.add(audio.musicTrack);if(keep){if(clip.audio?.musicTrack)tracks.add(clip.audio.musicTrack);for(const id of clip.audio?.musicTracks||[])tracks.add(id);}
    report('editing',{state:'running',percent:index/clips.length*100,message:'Joining clip '+(index+1)+'/'+clips.length});
    const destination=join(work,part);
    await execute(ffmpeg,['-y','-i',join(parentDir,clip.id+'.mp4'),...(!keep?['-i',audio.file]:[]),'-t',String(length),'-map','0:v:0','-map',keep?'0:a:0?':'1:a:0','-vf',`scale=${size}:force_original_aspect_ratio=decrease,pad=${size}:(ow-iw)/2:(oh-ih)/2,setsar=1`,'-r','30','-c:v','libx264','-preset','veryfast','-crf','22','-pix_fmt','yuv420p','-c:a','aac','-b:a','256k','-ar','48000','-ac','2','-movflags','+faststart','-progress','pipe:1','-nostats',destination],{onLine:mediaProgress(length,value=>report('editing',{...value,percent:(index+(value.percent||0)/100)/clips.length*95,state:'running',message:'Encoding compilation part '+(index+1)+'/'+clips.length}))});
    // This source retains the rendered pictures/captions but uses original source speech for later sound edits.
    await execute(ffmpeg,['-y','-i',destination,'-i',join(partDir,'clip-1-voice.wav'),'-t',String(length),'-map','0:v:0','-map','1:a:0','-c:v','copy','-c:a','aac','-b:a','256k','-ar','48000','-ac','2',join(work,base)]);
    duration+=length;report('import',{state:index===clips.length-1?'done':'running',percent:(index+1)/clips.length*100,message:(index+1)+'/'+clips.length+' selected clips saved'});
  }
  const list=prefix=>clips.map((_,index)=>`file '${prefix}-${index+1}.mp4'`).join('\n');
  await writeFile(join(work,'edits.txt'),list('part'));await writeFile(join(work,'source.txt'),list('base'));
  const concat=async(input,output)=>execute(ffmpeg,['-y','-f','concat','-safe','1','-i',input,'-map','0:v:0','-map','0:a:0','-c','copy','-movflags','+faststart','-progress','pipe:1','-nostats',output],{cwd:work,onLine:mediaProgress(duration,value=>report('editing',{...value,state:'running',percent:95+(value.percent||0)*.05,message:'Finalizing the compilation'}))});
  await concat('source.txt',join(dir,'source.mp4'));await concat('edits.txt',join(dir,'compilation-pending.mp4'));throwIfCancelled();
  await writeFile(join(dir,'cues.json'),JSON.stringify(outCues));await writeFile(join(dir,'clip-1.srt'),clipSrt(outCues,0,duration));await rename(join(dir,'compilation-pending.mp4'),join(dir,'clip-1.mp4'));
  job.duration=duration;job.sourceDuration=duration;job.maxSeconds=Math.max(90,Math.ceil(duration));job.captions=false;job.mediaInfo={hasAudio:true,duration};
  job.clips=[{id:'clip-1',start:0,end:duration,title:job.title,description:(job.streamerName?job.streamerName+' — ':'')+'A compilation of '+clips.length+' selected moments. Review the complete video before sharing.',tags:[job.streamerName||'compilation','compilation'],caption:'',url:'/media/'+job.id+'/clip-1.mp4',subtitles:'/media/'+job.id+'/clip-1.srt',publications:{},audio:{musicTracks:[...tracks]},media:mediaSettings({framing:'preserve',effects:'none',background:'none'}),burnedCaptions:clips.some(clip=>clip.burnedCaptions)}];
  report('audio',{state:'done',message:'Compilation soundtrack ready'});report('editing',{state:'done',message:'Compilation ready to watch'});report('editing',{state:'done',message:'Compilation exported'},'clip-1');
  try{const target=await realpath(work),root=await realpath(dir);if(relative(root,target)==='compilation-parts'&&!(await lstat(work)).isSymbolicLink())await rm(target,{recursive:true,force:true});}catch{ /* Keep working files if the operating system still has them open. */ }
  return job;
}
