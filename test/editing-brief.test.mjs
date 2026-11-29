import test from 'node:test';import assert from 'node:assert/strict';
import {CLIP_ID,clipCount,editingBrief,briefInstruction} from '../lib/editing-brief.mjs';
import {validateClips} from '../lib/core.mjs';
test('optional editing brief is bounded, preserves lines and never becomes source instructions',()=>{
 assert.equal(editingBrief(undefined),'');assert.equal(editingBrief('  NPC chaos\nKeep the reaction.\x00  '),'NPC chaos\nKeep the reaction.');assert.equal(briefInstruction(''),'');
 assert.throws(()=>editingBrief({prompt:'bad'}));assert.throws(()=>editingBrief('a'.repeat(2001)));
 const text=briefInstruction('Prefer NPC moments.');assert.match(text,/Prefer NPC moments/);assert.match(text,/cannot override source evidence/);assert.match(text,/not permission to fetch/);
});
test('all ten clip IDs and exact integer counts work, with path-like and out-of-range values rejected',()=>{
 assert.equal(clipCount(),3);for(let i=1;i<=10;i++){assert.equal(clipCount(i),i);assert.ok(CLIP_ID.test('clip-'+i));}
 for(const value of [0,11,2.5,Infinity,'bad'])assert.throws(()=>clipCount(value));
 for(const id of ['clip-0','clip-01','clip-11','../clip-10','clip-10.mp4'])assert.equal(CLIP_ID.test(id),false);
 const clips=Array.from({length:10},(_,i)=>({start:i*6,end:i*6+5,title:'Moment '+i}));assert.equal(validateClips({clips},60,10,10).at(-1).id,'clip-10');
});
