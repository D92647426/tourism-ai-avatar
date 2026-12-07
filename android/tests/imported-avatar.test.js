const test=require('node:test');
const assert=require('node:assert/strict');
const {parse}=require('../campus-web/js/campus-imported-avatar.js');
function model(extra={}) {
  const payload=Buffer.alloc(44);
  [0,0,0,1,0,0,0,1,0].forEach((v,i)=>payload.writeFloatLE(v,i*4));
  [0,1,2].forEach((v,i)=>payload.writeUInt16LE(v,36+i*2));
  const doc={asset:{version:'2.0'},buffers:[{byteLength:payload.length}],
    bufferViews:[{buffer:0,byteLength:36},{buffer:0,byteOffset:36,byteLength:6}],
    accessors:[{bufferView:0,count:3,type:'VEC3',componentType:5126,min:[0,0,0],max:[1,1,0]},
      {bufferView:1,count:3,type:'SCALAR',componentType:5123}],
    meshes:[{primitives:[{attributes:{POSITION:0},indices:1}]}],...extra};
  const raw=Buffer.from(JSON.stringify(doc));
  const json=Buffer.alloc(Math.ceil(raw.length/4)*4,32);raw.copy(json);
  const out=Buffer.alloc(28+json.length+payload.length);
  out.writeUInt32LE(0x46546c67,0);out.writeUInt32LE(2,4);out.writeUInt32LE(out.length,8);
  out.writeUInt32LE(json.length,12);out.writeUInt32LE(0x4e4f534a,16);json.copy(out,20);
  out.writeUInt32LE(payload.length,20+json.length);out.writeUInt32LE(0x004e4942,24+json.length);payload.copy(out,28+json.length);
  return out.buffer.slice(out.byteOffset,out.byteOffset+out.byteLength);
}
test('an embedded triangle imports without any remote asset',()=>{
  const r=parse(model(),1024*1024,10);
  assert.equal(r.count,3);assert.equal(r.component,5123);assert.equal(r.picture,null);
});
test('an invalid file, oversized model, and excessive face count are rejected',()=>{
  const good=model();assert.throws(()=>parse(new ArrayBuffer(32),1e6,10));
  assert.throws(()=>parse(good,32,10));
  assert.throws(()=>parse(good,1e6,0),/面数/);
});
test('remote buffers and unsupported required extensions are rejected',()=>{
  assert.throws(()=>parse(model({buffers:[{uri:'https://example.invalid/model.bin'}]}),1e6,10));
  assert.throws(()=>parse(model({extensionsRequired:['KHR_draco_mesh_compression']}),1e6,10));
});
test('indices outside the position buffer are rejected',()=>{
  const b=model(),v=new DataView(b);const start=28+v.getUint32(12,true);
  v.setUint16(start+36,9,true);
  assert.throws(()=>parse(b,1e6,10),/索引/);
});