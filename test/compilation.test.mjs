import test from 'node:test';import assert from 'node:assert/strict';
import {compilationSelection,compilationCues} from '../lib/compilation.mjs';
const parent={status:'ready',clips:Array.from({length:10},(_,i)=>({id:'clip-'+(i+1),url:'ready.mp4',start:i*10,end:i*10+8,title:'Moment '+i}))};
test('compilations preserve the requested order and accept ten distinct generated clips',()=>{
 const ids=parent.clips.map(clip=>clip.id).reverse(),selection=compilationSelection(parent,{clipIds:ids,music:'kevin_comedy',title:'<My>\ncompilation'});assert.equal(selection.clips[0].id,'clip-10');assert.equal(selection.duration,80);assert.equal(selection.title,'My compilation');assert.equal(selection.music,'kevin_comedy');
 for(const input of [{clipIds:['clip-1']},{clipIds:['clip-1','clip-1']},{clipIds:['clip-1','clip-11']},{clipIds:['clip-1','../clip-2']},{clipIds:['clip-1','clip-2'],music:'remote-url'}])assert.throws(()=>compilationSelection(parent,input));
 assert.throws(()=>compilationSelection({...parent,editing:true},{clipIds:['clip-1','clip-2']}));
});
test('compilation speech cues and word times follow the new order without leaking outside each cut',()=>{
 const cues=[{start:9,end:15,text:'First',words:[{text:'First',start:9,end:15}]},{start:30,end:34,text:'Second'}];const out=compilationCues(cues,[{start:30,end:33},{start:10,end:14}]);assert.deepEqual(out,[{start:0,end:3,text:'Second'},{start:3,end:7,text:'First',words:[{text:'First',start:3,end:7}]}]);
});
