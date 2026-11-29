import test from 'node:test';import assert from 'node:assert/strict';import {mkdtemp,mkdir,rm}from'node:fs/promises';import{tmpdir}from'node:os';import{join}from'node:path';
import {MUSIC_TRACKS,musicTrack,musicCredits,ensureMusic,chooseBatchMusic,usePlannedBackground}from'../lib/music-library.mjs';import{publicationDetails}from'../lib/metadata.mjs';import{planBatchSound}from'../lib/mood.mjs';import{mediaSettings}from'../lib/audio.mjs';
test('ten-clip comedy batches use ten real track IDs and never repeat until the pool is exhausted',()=>{
 const clips=Array.from({length:23},(_,i)=>({id:'clip-'+(i+1),start:i*8,end:i*8+6,mood:'playful',moodConfidence:1}));const selection=chooseBatchMusic(clips,{seed:3});assert.equal(MUSIC_TRACKS.length,10);for(const offset of [0,10])assert.equal(new Set(selection.slice(offset,offset+10).map(track=>track.id)).size,10);assert.notEqual(selection[9].id,selection[10].id);
 const settings=mediaSettings({background:'kevin_comedy',effects:'none'}),planned=planBatchSound(clips.slice(0,10),settings,'fixture');assert.equal(new Set(planned.map(clip=>clip.soundPlan.background)).size,10);for(const clip of planned)assert.equal(usePlannedBackground({...settings,soundSeed:clip.soundPlan.soundSeed},clip.soundPlan),true);
 assert.equal(usePlannedBackground({...settings,soundSeed:999},planned[0].soundPlan),false);assert.equal(usePlannedBackground({...settings,background:'kevin_snitch'},planned[0].soundPlan),false);assert.equal(usePlannedBackground(settings,{background:'ambient'}),false);
 assert.equal(chooseBatchMusic([{mood:'sad',moodConfidence:1}])[0],null);
});
test('reference music rotation varies titles and credits survive publishing normalization',()=>{
 assert.equal(new Set([0,1,2].map(seed=>musicTrack('kevin_comedy',seed).id)).size,3);assert.equal(musicTrack('http://evil.test'),null);
 const clip={title:'Nick Eh 30 scene',description:'A'.repeat(5000),audio:{musicTrack:'kevin_snitch'}};const details=publicationDetails(clip);assert.match(details.description,/Sneaky Snitch/);assert.match(details.description,/creativecommons.org/);assert.ok(Buffer.byteLength(details.description)<=2000);assert.deepEqual(publicationDetails({...clip,...details}),details);
 const switched=publicationDetails({...clip,...details,audio:{musicTrack:'kevin_duck'}});assert.match(switched.description,/Fluffing a Duck/);assert.ok(!switched.description.includes('Sneaky Snitch'));assert.match(musicCredits({audio:{musicTracks:['kevin_snitch','kevin_snitch','kevin_duck']}}),/Sneaky Snitch.*Fluffing a Duck/);
});
test('music downloads are bounded, cached and cannot follow a redirect to an unrelated host',async()=>{
 const configuredData=process.env.CLIPMAX_DATA_DIR;delete process.env.CLIPMAX_DATA_DIR;
 const root=await mkdtemp(join(tmpdir(),'clipmax-music-')),dir=join(root,'project');await mkdir(dir);let requests=0;const data=Buffer.alloc(2048);data.write('ID3');
 try{const fetcher=async()=>{requests++;return new Response(data,{headers:{'content-length':String(data.length)}});};const first=await ensureMusic('kevin_snitch',dir,{fetcher});assert.ok(first.file.endsWith('kevin_snitch.mp3'));await ensureMusic('kevin_snitch',dir,{fetcher});assert.equal(requests,1);
 let redirects=0;await assert.rejects(ensureMusic('kevin_duck',dir,{fetcher:async()=>{redirects++;return new Response(null,{status:302,headers:{location:'https://127.0.0.1/private'}});}}),/Unexpected music download/);assert.equal(redirects,1);
 await assert.rejects(ensureMusic('kevin_monkeys',dir,{fetcher:async()=>new Response('Not an MP3')}),/invalid MP3/);
 }finally{if(configuredData===undefined)delete process.env.CLIPMAX_DATA_DIR;else process.env.CLIPMAX_DATA_DIR=configuredData;await rm(root,{recursive:true,force:true});}
});
