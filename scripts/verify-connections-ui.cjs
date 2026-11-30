const {app,BrowserWindow}=require('electron');
const {createServer}=require('node:http');
const {readFileSync,writeFileSync,mkdirSync}=require('node:fs');
const {join}=require('node:path');
const assert=require('node:assert/strict');
const root=join(__dirname,'..');
let publisher={configured:false,profiles:[]},lastToken,opened=[],accounts=[];
const server=createServer(async(req,res)=>{
 const json=(data,code=200)=>{res.writeHead(code,{'Content-Type':'application/json'});res.end(JSON.stringify(data));};
 let body='';for await(const chunk of req)body+=chunk;
 const metaId='a'.repeat(48),pages=[{id:'111',name:'Partner Page',canPublish:true,instagram:{id:'222',username:'partner.creator',name:'Partner Creator'}}];
 if(req.url==='/api/oauth/start')return json({url:'https://www.facebook.com/v27.0/dialog/oauth?fixture=1',attemptId:metaId,desktop:true});
 if(req.url==='/api/oauth/'+metaId)return json({status:'selecting'});
 if(req.url==='/api/connections/meta/'+metaId+'/pages')return json({attemptId:metaId,pages});
 if(req.url==='/api/connections/meta/discover')return json({attemptId:metaId,pages});
 if(req.url==='/api/connections/meta/select'){const input=JSON.parse(body);assert.equal(input.pageId,'111');assert.equal(input.facebook,true);assert.equal(input.instagram,true);accounts=accounts.filter(a=>!['facebook','instagram'].includes(a.platform));accounts.push({id:'fb-page',platform:'facebook',name:'Partner Page',remoteId:'111',active:true,mode:'api'},{id:'ig-page',platform:'instagram',name:'Partner Creator',username:'partner.creator',parentPage:{id:'111',name:'Partner Page'},remoteId:'222',active:true,mode:'api'});return json({accounts});}
 if(req.url.startsWith('/api/social/dashboard'))return json({refreshing:false,lastStarted:Date.now(),scope:'Latest 20 videos per account; lifetime counters.',note:'Missing metrics are unavailable.',accounts:accounts.map(a=>({...a,status:'ready',posts:[{id:a.id,title:'Post by '+a.name,views:100,likes:5,comments:0,shares:null}],metrics:{views:{value:100,measured:1,total:1},likes:{value:5,measured:1,total:1},comments:{value:0,measured:1,total:1},shares:{value:null,measured:0,total:1}}})),combined:{views:{value:accounts.length*100,accounts:accounts.length,totalAccounts:accounts.length},likes:{value:accounts.length*5,accounts:accounts.length,totalAccounts:accounts.length},comments:{value:0,accounts:accounts.length,totalAccounts:accounts.length},shares:{value:null,accounts:0,totalAccounts:accounts.length}}});
 if(req.url==='/api/status')return json({downloader:true,connections:Object.fromEntries(accounts.map(a=>[a.platform,true])),accounts:{persistent:true,accounts,oauthReady:{}},publisher});
 if(req.url==='/api/jobs')return json([]);
 if(req.url==='/api/connections'){lastToken=JSON.parse(body);accounts=[{id:'ig-direct',platform:'instagram',name:'Test professional account',active:true,mode:'api'}];return json({accounts},201);}
 if(req.url==='/api/publisher/configure'){assert.equal(JSON.parse(body).apiKey,'fixture-key-only');publisher={configured:true,profiles:[{username:'studio',name:'Studio'}],plan:'fixture'};return json(publisher);}
 if(req.url==='/api/publisher/connect')return json({url:'https://app.upload-post.com/connect?token=fixture'});
 if(req.url==='/api/publisher/sync'){accounts.push({id:'linkedin-managed',platform:'linkedin',name:'Test member',active:true,mode:'managed',provider:'upload-post',profile:'studio'});return json({accounts});}
 const paths={'/':'index.html','/app.js':'app.js','/social.js':'social.js','/social.css':'social.css','/style.css':'style.css','/workflow.js':'workflow.js','/workflow.css':'workflow.css'};
 if(!paths[req.url])return json({},404);
 res.setHeader('Content-Type',req.url.endsWith('.js')?'text/javascript':req.url.endsWith('.css')?'text/css':'text/html');res.end(readFileSync(join(root,'public',paths[req.url])));
});
app.whenReady().then(async()=>{
 let win,code=0;const errors=[];
 try{
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  win=new BrowserWindow({show:false,width:1280,height:1000,webPreferences:{offscreen:true,contextIsolation:true}});
  win.webContents.on('console-message',(_event,level,message)=>{if(level>=3)errors.push(message)});
  await win.loadURL('http://127.0.0.1:'+server.address().port);await new Promise(r=>setTimeout(r,200));
  const js=code=>win.webContents.executeJavaScript(code);
  await js(`window.openedAuth=[];window.clipmaxDesktop={openAuth:async url=>window.openedAuth.push(url)};document.getElementById('add-connection-button').click()`);
  await new Promise(r=>setTimeout(r,100));
  assert.equal(await js(`document.getElementById('connection-method').value`),'oauth');
  assert.equal(await js(`document.getElementById('managed-fields').hidden`),true);
  assert.equal(await js(`document.getElementById('google-client-file-field').hidden`),false);
  await js(`document.getElementById('connection-platform').value='instagram';document.getElementById('connection-platform').dispatchEvent(new Event('change'))`);
  assert.equal(await js(`document.getElementById('connection-method').value`),'oauth');
  assert.ok(await js(`document.getElementById('oauth-help').textContent.includes('Facebook')`));
  await js(`document.getElementById('connection-method').value='token';document.getElementById('connection-method').dispatchEvent(new Event('change'))`);
  assert.equal(await js(`document.getElementById('media-url-field').hidden`),true);
  assert.equal(await js(`document.getElementById('connection-id-label').textContent`),'Instagram professional account ID');
  await js(`document.getElementById('connection-token').value='fixture-meta-token';document.getElementById('connection-account-id').value='12345';document.getElementById('connection-form').requestSubmit()`);
  await new Promise(r=>setTimeout(r,100));assert.equal(lastToken.instagramLogin,'facebook');assert.equal(lastToken.accountId,'12345');
  await js(`document.getElementById('new-connection').click()`);await new Promise(r=>setTimeout(r,100));
  await js(`document.getElementById('connection-method').value='managed';document.getElementById('connection-method').dispatchEvent(new Event('change'));document.getElementById('publisher-key').value='fixture-key-only';document.getElementById('publisher-save').click()`);
  await new Promise(r=>setTimeout(r,100));assert.equal(await js(`document.getElementById('publisher-key').value`),'');
  assert.equal(await js(`document.getElementById('publisher-profile').value`),'studio');
  await js(`document.getElementById('connection-form').requestSubmit()`);await new Promise(r=>setTimeout(r,100));
  assert.match((await js(`window.openedAuth`))[0],/^https:\/\/app.upload-post.com\/connect/);assert.equal(accounts.length,1);
  await js(`document.getElementById('publisher-sync').click()`);await new Promise(r=>setTimeout(r,100));
  assert.equal(await js(`document.querySelector('[name=auto-platform][value=linkedin]').disabled`),false);
  assert.equal(await js(`document.querySelector('[name=auto-platform][value=tiktok]').disabled`),true);
  assert.ok(!(await js(`document.getElementById('connection-list').innerHTML`)).includes('fixture-key-only'));
  await js(`document.getElementById('connect-meta-page').click()`);await new Promise(r=>setTimeout(r,150));
  await js(`window.clipmaxDesktop.openMetaAuth=async url=>window.openedAuth.push(url);document.getElementById('oauth-client-id').value='123';document.getElementById('oauth-client-secret').value='fixture-secret';document.getElementById('connection-form').requestSubmit()`);
  await new Promise(r=>setTimeout(r,2100));
  assert.equal(await js(`document.getElementById('meta-picker').hidden`),false);
  assert.match(await js(`document.getElementById('meta-ig-name').textContent`),/@partner.creator/);
  assert.equal(await js(`document.getElementById('meta-connect-facebook').checked`),true);
  assert.equal(await js(`document.getElementById('meta-connect-instagram').checked`),true);
  await js(`document.getElementById('connection-form').requestSubmit()`);await new Promise(r=>setTimeout(r,150));
  assert.equal(await js(`document.getElementById('connections-page').hidden`),false);
  assert.ok(await js(`document.getElementById('connection-list').textContent.includes('@partner.creator')`));
  assert.equal(await js(`document.querySelector('[name=auto-platform][value=facebook]').disabled`),false);
  assert.equal(await js(`document.querySelector('[name=auto-platform][value=instagram]').disabled`),false);
  assert.equal(await js(`document.getElementById('auto-upload').checked`),false);
  if(process.env.CLIPMAX_UI_SNAPSHOTS){mkdirSync(process.env.CLIPMAX_UI_SNAPSHOTS,{recursive:true});writeFileSync(join(process.env.CLIPMAX_UI_SNAPSHOTS,'connections.png'),(await win.webContents.capturePage()).toPNG());}
  await js(`document.getElementById('dashboard-nav').click()`);await new Promise(r=>setTimeout(r,150));
  assert.equal(await js(`document.getElementById('dashboard-page').hidden`),false);
  assert.match(await js(`document.getElementById('dashboard-metrics').textContent`),/300/);
  await js(`document.getElementById('dashboard-account').value='ig-page';document.getElementById('dashboard-account').dispatchEvent(new Event('change'))`);
  assert.match(await js(`document.getElementById('dashboard-content').textContent`),/Partner Creator/);
  assert.ok(!(await js(`document.getElementById('dashboard-content').textContent`)).includes('Post by Partner Page'));
  assert.match(await js(`document.getElementById('dashboard-metrics').textContent`),/—/);
  if(process.env.CLIPMAX_UI_SNAPSHOTS){await js(`document.getElementById('dashboard-account').value='all';document.getElementById('dashboard-account').dispatchEvent(new Event('change'))`);await new Promise(r=>setTimeout(r,100));writeFileSync(join(process.env.CLIPMAX_UI_SNAPSHOTS,'dashboard.png'),(await win.webContents.capturePage()).toPNG());}
  assert.deepEqual(errors,[]);console.log('PASS: Direct and managed connections, Facebook/Instagram Page picker, active identities, opt-in auto upload, and combined/individual dashboard statistics.');
 }catch(error){console.error(error);code=1}finally{win?.destroy();server.close();app.exit(code)}
});
