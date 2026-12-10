import {ApiError,idPattern,parseReply,prefix,questionPayload,request,sourceLink,statuses} from "./api.mjs";

const $ = id => document.getElementById(id);
const form = $("ask"), draft = $("question"), select = $("points");
const result = $("result"), player = $("player"), stage = $("avatar-stage");
let mode = "", conversation = null, speech = null, selection = null;
let lastReply = null, audioURL = "", recorder = null, micPending = false, recordTimer;

function hint(id,text="",error=false) {
  $(id).textContent = text;
  $(id).classList.toggle("error",error);
}
const motions={idle:"待机", recording:"听你说", transcribing:"识别中", thinking:"查资料", speaking:"正在播报"};
function animation() {
  const state = recorder || micPending ? "recording" : conversation?.kind ||
                (!player.paused && !player.ended ? "speaking" : "idle");
  if (stage.dataset.state === state) return;
  stage.dataset.state=state;
  $("avatar-state").textContent=motions[state];
  stage.dispatchEvent(new CustomEvent("guide:state", {detail:{state},bubbles:true}));
}
function setJob(kind) {
  const job={kind,controller:new AbortController()};
  conversation=job;
  $("send").disabled=true;
  $("record").disabled=true;
  $("upload").disabled=true;
  $("cancel").hidden=false;
  animation();
  return job;
}
function endJob(job) {
  if (conversation!==job) return;
  conversation=null;
  $("send").disabled=false;
  $("record").disabled=false;
  $("upload").disabled=false;
  $("cancel").hidden=true;
  animation();
}
function clearAudio(){
  speech?.abort();
  speech=null;
  player.pause();
  player.removeAttribute("src");
  player.load();
  player.hidden=true;
  if(audioURL)URL.revokeObjectURL(audioURL);
  audioURL="";
  $("speak").disabled=false;
  hint("audio-status");
}
function renderReply(answer, question, place){
  $("result-meta").textContent=`${statuses[answer.status]} · ${place}`;
  $("result-question").textContent=question;
  $("reply").textContent=answer.reply;
  const sources=$("sources");
  sources.replaceChildren();
  for(const source of answer.sources){
    const details=document.createElement("details");
    details.open=true;
    const summary=document.createElement("summary");
    summary.textContent=source.title;
    const excerpt=document.createElement("p");
    excerpt.textContent=source.excerpt;
    details.append(summary,excerpt);
    const url=sourceLink(source.source_url);
    if(url){
      const a=document.createElement("a");
      a.href=url;a.target="_blank";a.rel="noopener noreferrer";a.textContent="查看资料原文";
      details.append(a);
    }
    sources.append(details);
  }
  $("speak").hidden=answer.status!=="answered";
  result.hidden=false;
}
form.addEventListener("submit",async e=>{
  e.preventDefault();
  if(conversation || recorder || micPending) return;
  let body;
  try {body=questionPayload(draft.value,select.value);}
  catch(err){hint("feedback",err.message,true);return;}
  const place=select.selectedOptions[0]?.textContent || "未指定地点";
  const job=setJob("thinking");
  lastReply=null;clearAudio();result.hidden=true;
  hint("feedback","正在等导游查资料…");
  try{
    const answer=parseReply(await request(prefix+"/chat",{body,signal:job.controller.signal}));
    if(conversation!==job)return;
    lastReply=answer;
    renderReply(answer,body.message,place);
    hint("feedback");
  }catch(err){
    if(conversation!==job)return;
    const help=err.code==="POINT_NOT_FOUND"?"请切回「暂不指定地点」再试。":"";
    hint("feedback",err.message+help+"（草稿已保留）",true);
  }finally{endJob(job);}
});
$("cancel").addEventListener("click",()=>{
  if(!conversation)return;
  const active=conversation;
  active.controller.abort();
  endJob(active);
  hint("feedback","已取消等待，草稿保留。");
});
async function transcribe(file){
  if(conversation || recorder || micPending || !file)return;
  if(!/\.(wav|m4a|webm)$/i.test(file.name) || file.size===0 || file.size>10*1024*1024){
    hint("feedback","请选择 10 MiB 以内、最长 30 秒的 WAV、M4A 或 WebM。",true);return;
  }
  const previous=draft.value;
  const data=new FormData();
  data.append("file",file,file.name);
  const job=setJob("transcribing");
  hint("feedback",mode==="demo"?"模拟转写：会返回固定句子。":"正在上传录音并转写…");
  try{
    const response=await request(prefix+"/speech/transcriptions",{body:data,signal:job.controller.signal});
    if(conversation!==job)return;
    if(typeof response.text!=="string" || !response.text.trim())throw new ApiError("没有收到有效的转写文本。");
    if(draft.value!==previous && draft.value.trim()){
      hint("feedback","转写完成，保留你刚修改的文字。识别结果："+response.text);
    }else{
      draft.value=response.text.slice(0,500);
      hint("feedback",(mode==="demo"?"模拟转写完成。":"转写完成。")+"核对后点击「提问」。");
    }
  }catch(err){if(conversation===job)hint("feedback",err.message,true);}
  finally{endJob(job);}
}
$("upload").addEventListener("change",e=>{
  const file=e.target.files[0];e.target.value="";
  void transcribe(file);
});
$("record").addEventListener("click",async ()=>{
  if(recorder){if(recorder.state==="recording")recorder.stop();return;}
  if(conversation || micPending)return;
  const supported=["audio/webm;codecs=opus","audio/webm","audio/mp4"].find(
    type=>globalThis.MediaRecorder?.isTypeSupported(type));
  if(!supported || !navigator.mediaDevices?.getUserMedia){
    hint("feedback","浏览器不支持这类录音，可上传音频或直接打字。",true);return;
  }
  micPending=true;animation();
  $("record").disabled=true;$("send").disabled=true;$("upload").disabled=true;
  let stream;
  try{
    stream=await navigator.mediaDevices.getUserMedia({audio:true});
    const r=new MediaRecorder(stream,{mimeType:supported});
    const chunks=[];
    let failed=false;
    const reset=()=>{
      clearTimeout(recordTimer);
      stream.getTracks().forEach(track=>track.stop());
      recorder=null;
      $("record").textContent="开始录音";
      $("record").disabled=false;$("send").disabled=false;$("upload").disabled=false;
      animation();
    };
    r.addEventListener("dataavailable",e=>{if(e.data.size)chunks.push(e.data);});
    r.addEventListener("error",()=>{
      failed=true;reset();hint("feedback","录音失败，请上传文件或用文字。",true);
    },{once:true});
    r.addEventListener("stop",()=>{
      reset();
      if(failed)return;
      const ext=supported.includes("mp4")?"m4a":"webm";
      const file=new File(chunks,`recording.${ext}`,{type:r.mimeType});
      void transcribe(file);
    },{once:true});
    r.start();
    recorder=r;
    $("record").textContent="结束录音";$("record").disabled=false;
    hint("feedback","正在录音，28 秒后自动停止并提交转写。");
    recordTimer=setTimeout(()=>{if(r.state==="recording")r.stop();},28000);
  }catch(err){
    stream?.getTracks().forEach(track=>track.stop());
    $("record").disabled=false;$("send").disabled=false;$("upload").disabled=false;
    hint("feedback","麦克风不可用，可上传音频或直接打字。",true);
  }finally{micPending=false;animation();}
});
select.addEventListener("change",async ()=>{
  selection?.abort();
  const point=select.value;
  if(!point){$("narration").textContent="不指定地点，按通用校园问题提问。";return;}
  const controller=selection=new AbortController();
  $("narration").textContent="正在读取这一站的讲解…";
  try{
    const s=await request(prefix+`/points/${encodeURIComponent(point)}/narration`,{signal:controller.signal});
    if(!controller.signal.aborted)$("narration").textContent=typeof s.text==="string"?s.text:"本站暂无讲解。";
  }catch{
    if(!controller.signal.aborted)$("narration").textContent="本站讲解暂不可用，仍可提问。";
  }
});
$("speak").addEventListener("click",async ()=>{
  if(lastReply?.status!=="answered")return;
  if(audioURL){await player.play().catch(()=>hint("audio-status","请点击播放器的开始按钮。"));return;}
  const controller=speech=new AbortController();
  $("speak").disabled=true;
  hint("audio-status",mode==="demo"?"模拟模式只播放测试提示音，不是语音合成。":"正在请求 WAV…");
  try{
    const blob=await request(prefix+"/speech/synthesize",{
      body:{text:lastReply.reply}, audio:true, signal:controller.signal});
    if(speech!==controller)return;
    audioURL=URL.createObjectURL(blob);player.src=audioURL;player.hidden=false;
    const played=await player.play().then(()=>true,()=>false);
    if(!played && speech===controller)hint("audio-status","WAV 已收到，请点击播放器的开始按钮。");
    else if(mode!=="demo" && speech===controller)hint("audio-status","正在播放后端返回的语音。");
  }catch(err){if(speech===controller)hint("audio-status",err.message+" 回答仍可阅读。",true);}
  finally{if(speech===controller)$("speak").disabled=false;}
});
for(const name of ["playing","pause","ended","error"])player.addEventListener(name,animation);
window.addEventListener("pagehide",()=>{
  clearTimeout(recordTimer);recorder?.stream.getTracks().forEach(track=>track.stop());
  conversation?.controller.abort();selection?.abort();clearAudio();
});
async function boot(){
  try{
    ({mode}=await request("/client/config"));
    $("mode").textContent=mode==="demo"?"离线模拟 · 非实时问答":"FastAPI 联调模式";
    if(mode==="demo")$("mode-note").textContent="本地样例：固定转写和问答，WAV 是测试提示音；不会联网。";
    try{
      const {items}=await request(prefix+"/points");
      if(!Array.isArray(items))throw new ApiError("点位列表不符合契约。");
      for(const point of items.filter(p=>p && idPattern.test(p.id) && typeof p.name==="string")){
        select.add(new Option(point.name,point.id));
      }
      if(!items.length) $("narration").textContent="后端没有发布点位，可直接提问。";
    }catch(err){$("narration").textContent=err.message+" 可先尝试不指定地点提问。";}
  }catch(err){$("mode").textContent="未连接";hint("feedback",err.message,true);}
}
void boot();

let avatar;
$("model-file").addEventListener("change",async e=>{
  const model=e.target.files[0];e.target.value="";
  if(!model)return;
  if(!model.name.toLowerCase().endsWith(".glb") || model.size>192*1024*1024){
    hint("model-status","请选择不超过 192 MiB 的 GLB。",true);return;
  }
  try{
    hint("model-status","正在本机加载模型…");
    const {mountAvatar}=await import("/avatar.bundle.mjs");
    avatar ??= mountAvatar(stage,$("stand-in"));
    await avatar.load(model);
    hint("model-status","本机模型 · 拖动可观察其他角度");
  }catch(err){hint("model-status","模型加载失败："+err.message,true);}
});
