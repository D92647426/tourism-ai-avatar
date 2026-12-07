import test from "node:test";
import assert from "node:assert/strict";
import {ApiError,questionPayload,parseReply,sourceLink} from "./api.mjs";

test("point_id is optional and space-only text is invalid",()=>{
  assert.deepEqual(questionPayload(" 这里有什么？ ","pc-demo-moon-lake"),
                   {message:"这里有什么？",point_id:"pc-demo-moon-lake"});
  assert.deepEqual(questionPayload("你好",""),{message:"你好"});
  for(const value of ["  ","x".repeat(501)])assert.throws(()=>questionPayload(value,""),ApiError);
  assert.throws(()=>questionPayload("问","a/b"),ApiError);
});
test("successful answers require valid citations",()=>{
  const reply={status:"answered",reply:"讲解",sources:[
    {document_id:"source-1",title:"来源",excerpt:"摘录"}]};
  assert.equal(parseReply(reply),reply);
  assert.throws(()=>parseReply({...reply,sources:[]}),ApiError);
  assert.throws(()=>parseReply({...reply,status:"no_answer"}),ApiError);
  assert.throws(()=>parseReply({...reply,status:"__proto__"}),ApiError);
});
test("only plain HTTP(S) citation links are clickable",()=>{
  assert.equal(sourceLink("https://www.bjut.edu.cn/"),"https://www.bjut.edu.cn/");
  for(const url of ["javascript:alert(1)","https://a:b@example.com/","file:///C:/secret.txt","err",null])
    assert.equal(sourceLink(url),null);
});
