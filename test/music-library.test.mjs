import test from 'node:test';import assert from 'node:assert/strict';import {mkdtemp,mkdir,rm}from'node:fs/promises';import{tmpdir}from'node:os';import{join}from'node:path';
import {MUSIC_TRACKS,musicTrack,musicCredits,ensureMusic}from'../lib/music-library.mjs';import{publicationDetails}from'../lib/metadata.mjs';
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
