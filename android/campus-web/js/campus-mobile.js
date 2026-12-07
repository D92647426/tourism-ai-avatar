/* Transport for OPS-01 and MOB-01 through MOB-04. */
(function (root) {
    'use strict';
    var base = '/api/v1/mobile';
    var connectionTimeout = 6000, requestTimeout = 24500;
    var resourceId = /^[a-z0-9][a-z0-9-]{0,63}$/;

    function create(bridge) {
        var sequence = 0, waiting = new Map(), disposed = false;
        var nonce = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);

        function error(code,status) {
            var problem = new Error(code);
            problem.code = code; problem.status = status;
            return problem;
        }

        if (bridge) bridge.onmessage = function (event) {
            var reply;
            try { reply = JSON.parse(event.data); } catch (_) { return; }
            var done = reply && waiting.get(reply.id);
            if (done) done(reply);
        };

        async function web(path, body, signal, deadline) {
            var controller = new AbortController();
            function abort() { controller.abort(); }
            if (signal && signal.aborted) abort();
            if (signal) signal.addEventListener('abort',abort,{once:true});
            var timer = setTimeout(abort,deadline);
            try {
                var response = await root.fetch(path,body === undefined ? {signal:controller.signal} : {
                    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:controller.signal
                });
                if (path.endsWith('/narration/audio')) {
                    if (!response.ok || (response.headers.get('content-type') || '').split(';')[0].trim() !== 'audio/wav') {
                        throw error('NARRATION_AUDIO_UNAVAILABLE',response.status);
                    }
                    var wav = await response.blob();
                    if (wav.size <= 44 || wav.size > 4 * 1024 * 1024) throw error('INVALID_NARRATION_AUDIO',502);
                    return {blob:wav};
                }
                var data;
                try { data = await response.json(); } catch (_) {}
                if (!response.ok || !data) throw error(data && data.code || 'CAMPUS_SERVICE_UNAVAILABLE',response.status);
                return data;
            } catch (failure) {
                if (signal && signal.aborted) throw error('CAMPUS_REQUEST_ABORTED',0);
                if (controller.signal.aborted) throw error('CAMPUS_SERVICE_TIMEOUT',503);
                if (failure.code) throw failure;
                throw error('CAMPUS_SERVICE_UNAVAILABLE',503);
            } finally {
                clearTimeout(timer); if (signal) signal.removeEventListener('abort',abort);
            }
        }

        function remote(path, body, signal, deadline) {
            deadline = deadline || requestTimeout;
            if (disposed) return Promise.reject(error('CAMPUS_SERVICE_UNAVAILABLE',503));
            if (!bridge) {
                if (root.location.origin === 'https://appassets.androidplatform.net') {
                    return Promise.reject(error('CAMPUS_BRIDGE_UNAVAILABLE',503));
                }
                return web(path,body,signal,deadline);
            }
            return new Promise(function (resolve,reject) {
                var id = nonce + '-' + (++sequence);
                var timer = setTimeout(function () { finish(null,error('CAMPUS_SERVICE_TIMEOUT',503)); },deadline);
                function abort() { finish(null,error('CAMPUS_REQUEST_ABORTED',0)); }
                function finish(reply, problem) {
                    waiting.delete(id); clearTimeout(timer);
                    if (signal) signal.removeEventListener('abort',abort);
                    if (problem) reject(problem);
                    else if (reply.status >= 200 && reply.status < 300 && reply.data && typeof reply.data === 'object') resolve(reply.data);
                    else reject(error(reply.code || 'CAMPUS_SERVICE_UNAVAILABLE',reply.status || 503));
                }
                if (signal && signal.aborted) { abort(); return; }
                waiting.set(id,finish);
                if (signal) signal.addEventListener('abort',abort,{once:true});
                try { bridge.postMessage(JSON.stringify({id:id,path:path,body:body === undefined ? null : body})); }
                catch (_) { finish(null,error('CAMPUS_SERVICE_UNAVAILABLE',503)); }
            });
        }

        async function checkConnection(signal) {
            try {
                var health = await remote('/healthz',undefined,signal,connectionTimeout);
                if (health.status === 'ok') return {ready:true};
                return {ready:false,reason:'INVALID_HEALTH_RESPONSE'};
            } catch (failure) {
                return {ready:false,reason:failure.code,status:failure.status};
            }
        }

        async function status() {
            return (await checkConnection()).ready;
        }

        async function points(signal) {
            var data = await remote(base + '/points',undefined,signal,connectionTimeout);
            if (!Array.isArray(data.items)) throw error('INVALID_CAMPUS_RESPONSE',502);
            return data.items.filter(function (item) { return item && typeof item.id === 'string'
                && resourceId.test(item.id) && typeof item.name === 'string' && item.name.trim(); });
        }

        async function narration(pointId, signal) {
            if (typeof pointId !== 'string' || !resourceId.test(pointId)) throw error('INVALID_POINT',422);
            var data = await remote(base + '/points/' + pointId + '/narration',undefined,signal);
            if (data.point_id !== pointId || typeof data.title !== 'string' || !data.title.trim()
                || typeof data.text !== 'string' || !data.text.trim()) throw error('INVALID_CAMPUS_RESPONSE',502);
            return data;
        }

        async function narrationWav(pointId, signal) {
            if (typeof pointId !== 'string' || !resourceId.test(pointId)) throw error('INVALID_POINT',422);
            var data = await remote(base + '/points/' + pointId + '/narration/audio',undefined,signal,29000);
            var blob = data.blob;
            if (!blob) {
                if (typeof data.wav !== 'string' || data.wav.length > 5592408) throw error('INVALID_NARRATION_AUDIO',502);
                var raw;
                try { raw = root.atob(data.wav); } catch (_) { throw error('INVALID_NARRATION_AUDIO',502); }
                blob = new root.Blob([Uint8Array.from(raw,function (c) { return c.charCodeAt(0); })],{type:'audio/wav'});
            }
            if (blob.size <= 44 || blob.size > 4 * 1024 * 1024) throw error('INVALID_NARRATION_AUDIO',502);
            var header = new Uint8Array(await blob.slice(0,12).arrayBuffer());
            if (String.fromCharCode.apply(null,header.slice(0,4)) !== 'RIFF' ||
                String.fromCharCode.apply(null,header.slice(8,12)) !== 'WAVE') throw error('INVALID_NARRATION_AUDIO',502);
            return blob;
        }

        async function ask(message, pointId, signal) {
            if (typeof message !== 'string' || !message.trim() || Array.from(message).length > 500) {
                throw error('INVALID_REQUEST',422);
            }
            var question = {message:message};
            var result;
            if (typeof pointId === 'string' && resourceId.test(pointId)) question.point_id = pointId;
            try { result = await remote(base + '/chat',question,signal); }
            catch (failure) {
                if (failure.status !== 404 || failure.code !== 'POINT_NOT_FOUND' || !question.point_id) throw failure;
                result = await remote(base + '/chat',{message:message},signal);
            }
            var sourcesValid = Array.isArray(result.sources) && result.sources.every(function (source) {
                return source && typeof source.document_id === 'string' && resourceId.test(source.document_id)
                    && typeof source.title === 'string' && source.title.trim()
                    && typeof source.excerpt === 'string' && source.excerpt.trim();
            });
            if (!['answered','out_of_scope','no_answer'].includes(result.status) || typeof result.reply !== 'string'
                || !result.reply.trim() || !sourcesValid || (result.status === 'answered') !== (result.sources.length > 0)) {
                throw error('INVALID_CAMPUS_RESPONSE',502);
            }
            return result;
        }

        return {status:status,checkConnection:checkConnection,points:points,narration:narration,narrationWav:narrationWav,ask:ask,
            match:function (fix, signal) { return remote(base + '/geofences/match',fix,signal); },
            destroy:function () {
                disposed = true;
                waiting.forEach(function (done) { done(null,error('CAMPUS_REQUEST_ABORTED',0)); });
                if (bridge) bridge.onmessage = null;
            }};
    }

    function connectionHint(result) {
        if (result.ready) return '服务已连通 · 发一条问题检查知识库';
        if (result.reason === 'CAMPUS_SERVICE_TIMEOUT') return '检测超时 · 检查地址、端口和同一 Wi-Fi';
        if (result.reason === 'INVALID_HEALTH_RESPONSE' || result.status === 404) return '地址可访问，但不是预期的校园服务 · 检查服务地址';
        if (result.reason === 'CAMPUS_BRIDGE_UNAVAILABLE') return '本地导览可用 · 当前 Android WebView 不支持问答连接';
        return '连接未成功 · 检查地址、端口和同一 Wi-Fi；本地导览仍可用';
    }

    function questionFailureHint(failure) {
        var hints = {
            CHAT_UNAVAILABLE:'服务器已连接，但知识库或模型暂不可用，草稿已保留。',
            CAMPUS_SERVICE_TIMEOUT:'问答等待超时，草稿已保留。可测试连接后重试。',
            CAMPUS_SERVICE_UNAVAILABLE:'问答暂时连不上，草稿已保留。可检查网络后重试。',
            CAMPUS_SERVICE_BUSY:'问答请求较多，草稿已保留。请稍后重试。',
            INVALID_CAMPUS_RESPONSE:'服务器回答不符合手机接口约定，草稿已保留。请联系后端组员。',
            CAMPUS_BRIDGE_UNAVAILABLE:'此 Android WebView 不支持问答连接，草稿已保留。'
        };
        if (failure.status === 422) return '请检查问题内容后重试。';
        if (failure.status === 404 || failure.status === 405) return '服务器可访问，但问答接口尚未接通，草稿已保留。';
        return hints[failure.code] || '问答暂时不可用，草稿已保留。';
    }

    root.CampusMobile = {create:create,connectionHint:connectionHint,questionFailureHint:questionFailureHint};
})(window);
