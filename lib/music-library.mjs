import {mkdir,writeFile,rename,unlink,stat} from 'node:fs/promises';
import {join,dirname} from 'node:path';
import {randomUUID} from 'node:crypto';
import {requestSignal,throwIfCancelled} from './cancellation.mjs';

export const MUSIC_TRACKS = [
  {id:'kevin_snitch',title:'Sneaky Snitch',mood:'Sneaky setups',moods:['awkward','tense'],isrc:'USUAN1100772'},
  {id:'kevin_monkeys',title:'Monkeys Spinning Monkeys',mood:'Playful chaos',moods:['playful','surprised'],isrc:'USUAN1400011'},
  {id:'kevin_duck',title:'Fluffing a Duck',mood:'Goofy payoffs',moods:['playful','awkward'],isrc:'USUAN1100768'},
  {id:'kevin_weasel',title:'Scheming Weasel (faster version)',file:'Scheming Weasel faster',mood:'Mischievous chases',moods:['awkward','surprised'],isrc:'USUAN1100085'},
  {id:'kevin_investigations',title:'Investigations',mood:'Deadpan mystery',moods:['awkward','tense','neutral'],isrc:'USUAN1100646'},
  {id:'kevin_forward',title:'Move Forward',mood:'Bouncy action',moods:['hype','playful'],isrc:'USUAN1300018'},
  {id:'kevin_adventure',title:'Call to Adventure',mood:'Comic action payoff',moods:['hype','surprised'],isrc:'USUAN1300022'},
  {id:'kevin_sneaky_adventure',title:'Sneaky Adventure',mood:'Suspicious setup',moods:['tense','awkward'],isrc:'USUAN1100644'},
  {id:'kevin_carefree',title:'Carefree',mood:'Light relaxed contrast',moods:['warm','neutral'],isrc:'USUAN1400037'},
  {id:'kevin_disco',title:'Disco Lounge',mood:'Laid-back groove',moods:['warm','neutral','playful'],isrc:'USUAN1100602'}
].map(track=>({...track,artist:'Kevin MacLeod',url:'https://incompetech.com/music/royalty-free/mp3-royaltyfree/'+encodeURIComponent(track.file||track.title)+'.mp3',source:'https://incompetech.com/music/royalty-free/index.html?isrc='+track.isrc,license:'https://creativecommons.org/licenses/by/4.0/'}));
export const LICENSED_BACKGROUNDS = ['kevin_comedy',...MUSIC_TRACKS.map(track=>track.id)];
export function musicTrack(id,seed=0) {return MUSIC_TRACKS.find(track=>track.id===id)||(id==='kevin_comedy'?MUSIC_TRACKS[(Number(seed)>>>0)%MUSIC_TRACKS.length]:null);}
export function usePlannedBackground(settings,plan) {
  return Boolean(plan&&(settings.background==='auto'||settings.background==='kevin_comedy'&&plan.palette==='kevin_comedy'&&settings.soundSeed===plan.soundSeed));
}
export function chooseBatchMusic(clips,{seed=0,previous=[]}={}) {
  const used=new Set(),last=previous.at(-1);let lastId=last;
  return clips.map((clip,index)=>{
    // A comedy palette should still leave sincere sadness unscored.
    if(clip.mood==='sad'&&clip.moodConfidence>=.6)return null;
    const available=MUSIC_TRACKS.filter(track=>!used.has(track.id));
    if(!available.length)used.clear();
    const pool=(available.length?available:MUSIC_TRACKS).filter(track=>track.id!==lastId),candidates=pool.length?pool:MUSIC_TRACKS;
    const order=candidates.map((track,i)=>({track,rank:(track.moods.includes(clip.mood)?4:0)+(track.id!==previous[index]?1:0),tie:(i+(Number(seed)>>>0)+index)%MUSIC_TRACKS.length})).sort((a,b)=>b.rank-a.rank||a.tie-b.tie);
    const track=order[0].track;used.add(track.id);lastId=track.id;return track;
  });
}
export function musicCredits(clip) {
  const ids=[...new Set([clip.audio?.musicTrack,...(clip.audio?.musicTracks||[])].filter(Boolean))];
  const tracks=ids.map(id=>musicTrack(id)).filter(Boolean);
  return tracks.length ? 'Music: '+tracks.map(track=>'“'+track.title+'”').join(', ')+' by Kevin MacLeod (incompetech.com). CC BY 4.0: https://creativecommons.org/licenses/by/4.0/ . Music excerpted, looped and mixed for this edit.' : '';
}
export async function ensureMusic(id,dir,{fetcher=fetch,onProgress=()=>{}}={}) {
  const track=musicTrack(id);if(!track)throw new Error('Choose a supported music track.');
  const cache=join(process.env.CLIPMAX_DATA_DIR||dirname(dir),'_music'),file=join(cache,track.id+'.mp3');await mkdir(cache,{recursive:true});
  try{const info=await stat(file);if(info.isFile()&&info.size>1024&&info.size<24*1024*1024)return {file,track};}catch{}
  const temporary=join(cache,track.id+'-'+randomUUID()+'.part');
  try {
    onProgress({percent:null,message:'Downloading '+track.title+' from the composer'});
    let target=track.url,response;
    for(let attempt=0;attempt<4;attempt++){
      const destination=new URL(target);if(destination.protocol!=='https:'||destination.username||destination.password||destination.port||!(destination.hostname==='incompetech.com'||destination.hostname.endsWith('.incompetech.com')))throw new Error('Unexpected music download destination.');
      response=await fetcher(target,{signal:requestSignal(120000),redirect:'manual'});
      if(![301,302,303,307,308].includes(response.status))break;
      await response.body?.cancel();const location=response.headers.get('location');if(!location)throw new Error('Music download redirect is missing.');target=new URL(location,target).href;
    }
    if(!response.ok)throw new Error('Music download failed ('+response.status+'). Retry when the composer’s site is available.');
    const final=new URL(response.url||track.url);if(final.protocol!=='https:'||!(final.hostname==='incompetech.com'||final.hostname.endsWith('.incompetech.com')))throw new Error('Unexpected music download destination.');
    const total=Number(response.headers.get('content-length'))||null,parts=[];let size=0;
    if(total>24*1024*1024)throw new Error('Music download is too large.');
    for await(const part of response.body){throwIfCancelled();size+=part.length;if(size>24*1024*1024)throw new Error('Music download is too large.');parts.push(Buffer.from(part));onProgress({percent:total?Math.min(99.9,size/total*100):null,bytes:size,totalBytes:total,message:'Downloading '+track.title});}
    const bytes=Buffer.concat(parts);if(bytes.length<1024||!((bytes[0]===0x49&&bytes[1]===0x44&&bytes[2]===0x33)||(bytes[0]===0xff&&(bytes[1]&0xe0)===0xe0)))throw new Error('The music server returned an invalid MP3.');
    await writeFile(temporary,bytes);await rename(temporary,file);await writeFile(join(cache,track.id+'-credit.json'),JSON.stringify(track,null,2));return {file,track};
  } finally {await unlink(temporary).catch(()=>{});}
}
