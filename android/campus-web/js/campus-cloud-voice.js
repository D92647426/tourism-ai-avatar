/* Client-side recording and explicit cloud speech; built-in offline guide stays independent. */
(function(root){
    'use strict';
    function create(options){
        var record=document.getElementById('cloudRecord'), replay=document.getElementById('cloudReplay'),
            player=document.getElementById('cloudAudio'), status=document.getElementById('cloudVoiceStatus');
        var generation=0, recording=null, pendingMic=false, timer=null, job=null, url=null, answer=null;
        function message(text){status.textContent=text;}
        function current(){return !document.hidden && root.CampusAppActive!==false;}
        function cancelPlayback(){
            player.pause();player.removeAttribute('src');player.load();player.hidden=true;
            if(url) URL.revokeObjectURL(url);
            url=null;
        }
        function refresh(){
            record.disabled=pendingMic || (!!job && !recording) || (!recording && options.busy());
            replay.disabled=!answer || !!job || !!recording || pendingMic;
        }
        function stop(){
            generation++;
            clearTimeout(timer);
            var capt=recording;recording=null;
            if(capt){
                capt.stream.getTracks().forEach(function(track){track.stop();});
                if(capt.state!=='inactive') capt.stop();
            }
            if(job) job.abort();
            job=null;
            cancelPlayback();
            options.state('idle');
            record.textContent='录音转写';
            refresh();
        }
        function errorHint(error,what){
            if(error.code==='AUDIO_SILENT') return '录音太轻，靠近麦克风再试。';
            if(error.code==='INVALID_AUDIO'||error.code==='AUDIO_TOO_LONG'||error.code==='AUDIO_TOO_LARGE')
                return '录音格式、大小或时长不合适，请重录一小段。';
            if(error.status===404||error.status===405) return '服务当前没有这个语音接口，请启动语音版 FastAPI。';
            return what+'暂不可用。可以继续打字、阅读或用系统回听。';
        }
        async function useRecording(blob,startDraft,token){
            var active=job=new AbortController();
            options.state('thinking');message('录音已结束，正在转写…');refresh();
            try{
                var text=await options.service.transcribe(blob,active.signal);
                if(token!==generation || !current())return;
                if(options.draft()===startDraft || !options.draft()){
                    options.setDraft(text);message('转写完成，核对文字再点发送。');
                }else message('已保留你刚编辑的草稿。转写结果：'+text);
            }catch(error){if(token===generation)message(errorHint(error,'转写'));}
            finally{if(job===active){job=null;options.state('idle');refresh();}}
        }
        async function start(){
            if(recording){if(recording.state==='recording')recording.stop();return;}
            if(options.busy() || pendingMic || job)return;
            if(!options.online()){message('先在「问答设置」连接 FastAPI，或使用系统识别。');return;}
            var supported=['audio/webm;codecs=opus','audio/webm','audio/mp4'].find(function(type){
                return root.MediaRecorder?.isTypeSupported(type);
            });
            if(!supported||!navigator.mediaDevices?.getUserMedia){
                message('此 WebView 不支持录音，可用系统识别或打字。');return;
            }
            stop();options.stopSystem();message('正在申请麦克风…');
            var token=generation, stream, chunks=[], broken=false, prior=options.draft();
            pendingMic=true;refresh();
            try{
                stream=await navigator.mediaDevices.getUserMedia({audio:true});
                if(token!==generation || document.hidden){stream.getTracks().forEach(function(track){track.stop();});return;}
                var recorder=new MediaRecorder(stream,{mimeType:supported,audioBitsPerSecond:64000});
                recorder.addEventListener('dataavailable',function(event){if(event.data.size)chunks.push(event.data);});
                recorder.addEventListener('error',function(){
                    broken=true;
                    if(token===generation){stop();message('录音失败，可重试或使用系统识别。');}
                },{once:true});
                recorder.addEventListener('stop',function(){
                    clearTimeout(timer);stream.getTracks().forEach(function(track){track.stop();});
                    if(token!==generation || broken)return;
                    recording=null;record.textContent='录音转写';
                    var mime=(recorder.mimeType || supported).split(';')[0];
                    var blob=new Blob(chunks,{type:mime});
                    if(!blob.size){options.state('idle');message('没有录到声音，请重试。');refresh();return;}
                    useRecording(blob,prior,token);
                },{once:true});
                recorder.start();recording=recorder;
                options.state('listening');record.textContent='结束并转写';message('正在录音，25 秒后自动停止。');
                timer=setTimeout(function(){if(recorder.state==='recording')recorder.stop();},25000);
            }catch(_){
                stream?.getTracks().forEach(function(track){track.stop();});
                if(token===generation){options.state('idle');message('没能打开麦克风。可以打字或检查权限。');}
            }finally{pendingMic=false;refresh();}
        }
        async function play(){
            if(!answer || job || recording || pendingMic)return;
            if(!options.canPlay()){message('当前静音或在安静区域，可阅读文字。');return;}
            if(url){player.play().catch(function(){message('请点播放器的播放键。');});return;}
            options.stopSystem();message('正在请求云端语音…');
            var token=generation, active=job=new AbortController();refresh();
            try{
                var blob=await options.service.synthesize(answer,active.signal);
                if(token!==generation || !current() || !options.canPlay())return;
                url=URL.createObjectURL(blob);player.src=url;player.hidden=false;
                await player.play().catch(function(){message('WAV 已收到，请点播放器的播放键。');});
            }catch(error){if(token===generation)message(errorHint(error,'云端播报'));}
            finally{if(job===active){job=null;refresh();}}
        }
        record.addEventListener('click',start);
        replay.addEventListener('click',play);
        player.addEventListener('playing',function(){options.cloudSpeaking(true);message('正在播放后端返回的 WAV。');});
        function idle(){options.cloudSpeaking(false);}
        player.addEventListener('pause',idle);player.addEventListener('ended',idle);
        player.addEventListener('error',function(){idle();if(player.src)message('音频无法播放，文字仍可阅读。');});
        refresh();
        return {stop:stop,refresh:refresh,setAnswer:function(value){stop();answer=value;message('');refresh();},
            awaitingPermission:function(){return pendingMic;},
            busy:function(){return !!(recording||pendingMic||job||!player.paused);}};
    }
    root.CampusCloudVoice={create:create};
})(window);
