const test = require('node:test'), assert = require('node:assert/strict'), crypto = require('node:crypto');
const { load } = require('../gas_mock');
const FILE = require('path').join(__dirname, '..', '..', 'backend', 'Code.gs');
function family() {
  const env = load(FILE, { owner: 'kevin@example.com' });
  env.ctx.setupAxis();
  const add = (sub,email) => env.ctx.axAdd_('members',{sub,email,name:email,status:'active',role:'adult',admin:true});
  add('12345','kevin@example.com'); add('67890','other@example.com');
  const s=env.ctx.axNewSession_('12345','AXIS'), other=env.ctx.axNewSession_('67890','Other');
  const token='t_'+crypto.randomBytes(32).toString('base64url'), id='w_'+crypto.randomBytes(16).toString('base64url');
  const hash='h_'+crypto.createHash('sha256').update(token).digest('base64url');
  const call=(op,args={})=>env.post({op,s,...args});
  const device=(op,args={})=>env.post({op,id,token,...args});
  const setup=()=>call('ppw_setup',{id,hash});
  return {env,s,other,id,token,hash,call,device,setup};
}
const cipher=()=> 'v1.'+crypto.randomBytes(44).toString('base64url');
const cid=()=> 'w_'+crypto.randomBytes(16).toString('base64url');
test('authenticated owner pairs, widget reads only opaque snapshot',()=>{
  const F=family();
  assert.equal(F.env.post({op:'ppw_setup',id:F.id,hash:F.hash,s:F.other}).error,'owner_only');
  assert.ok(F.setup().ok); assert.ok(F.setup().ok);
  assert.equal(F.device('ppw_read').snapshot,'');
  const snapshot=cipher();
  assert.equal(F.call('ppw_exchange',{id:F.id,snapshot}).items.length,0);
  assert.equal(F.device('ppw_read').snapshot,snapshot);
  assert.equal(F.env.post({op:'ppw_read',id:F.id,token:'t_'+'Z'.repeat(43)}).error,'widget_denied');
  for(const op of ['docs_since','calendars','family','ppw_exchange','ppw_revoke','ppw_setup']) {
    assert.ok(F.device(op).error,op+' must be denied');
  }
  assert.ok(!JSON.stringify(F.env.rows('pp_widget')).includes(F.token),'raw token not persisted');
});
test('queue is encrypted, retries idempotent and acknowledgment atomic',()=>{
  const F=family();F.setup();
  const commandId=cid(), data=cipher();
  assert.ok(F.device('ppw_submit',{commandId,data}).ok);
  assert.ok(F.device('ppw_submit',{commandId,data}).ok);
  assert.equal(F.device('ppw_submit',{commandId,data:cipher()}).error,'widget_id_conflict');
  assert.equal(F.device('ppw_submit',{commandId:cid(),data:'{"minutes":90}'}).error,'not_encrypted');
  const received=F.call('ppw_exchange',{id:F.id}).items;
  assert.equal(received.length,1); assert.equal(received[0].data,data);
  assert.equal(F.call('ppw_exchange',{id:F.id,acks:[commandId]}).error,'widget_snapshot_required');
  assert.equal(F.call('ppw_revoke').error,'widget_pending');
  const newId=cid();
  F.device('ppw_submit',{commandId:newId,data:cipher()});
  const snapshot=cipher();
  const res=F.call('ppw_exchange',{id:F.id,snapshot,acks:[commandId]});
  assert.equal(res.items.length,1); assert.equal(res.items[0].id,newId);
  assert.equal(F.device('ppw_read').snapshot,snapshot);
  assert.equal(F.call('ppw_exchange',{id:F.id,snapshot,acks:[newId]}).items.length,0);
  assert.ok(F.call('ppw_revoke').ok);
  assert.equal(F.device('ppw_read').error,'widget_denied');
});
test('wrong owner and pairing replacement cannot access existing queue',()=>{
  const F=family();F.setup();
  assert.equal(F.env.post({op:'ppw_exchange',s:F.other,id:F.id}).error,'owner_only');
  assert.equal(F.call('ppw_setup',{id:cid(),hash:F.hash}).error,'widget_already_paired');
  assert.equal(F.call('ppw_exchange',{id:cid()}).error,'widget_not_paired');
});
