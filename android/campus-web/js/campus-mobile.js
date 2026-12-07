/* Transport for OPS-01 and MOB-01 through MOB-04. */
(function (root) {
    'use strict';
    var base = '/api/v1/mobile';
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

        async function web(path, body, signal) {
            var controller = new AbortController();
            function abort() { controller.abort(); }
            if (signal && signal.aborted) abort();
            if (signal) signal.addEventListener('abort',abort,{once:true});
            var timer = setTimeout(abort,24500);
            try {
                var response = await root.fetch(path,body === undefined ? {signal:controller.signal} : {
                    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:controller.signal
                });
                var data;
                try { data = await response.json(); } catch (_) {}
                if (!response.ok || !data) throw error(data && data.code || 'CAMPUS_SERVICE_UNAVAILABLE',response.status);
                return data;
            } finally {
                clearTimeout(timer); if (signal) signal.removeEventListener('abort',abort);
            }
        }

        function remote(path, body, signal) {
            if (disposed) return Promise.reject(error('CAMPUS_SERVICE_UNAVAILABLE',503));
            if (!bridge) {
                if (root.location.origin === 'https://appassets.androidplatform.net') {
                    return Promise.reject(error('CAMPUS_SERVICE_UNAVAILABLE',503));
                }
                return web(path,body,signal);
            }
            return new Promise(function (resolve,reject) {
                var id = nonce + '-' + (++sequence);
                var timer = setTimeout(function () { finish(null,error('CAMPUS_SERVICE_TIMEOUT',503)); },24500);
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

        async function status() {
            try {
                return (await remote('/healthz')).status === 'ok';
            } catch (_) { return false; }
        }

        async function points() {
            var data = await remote(base + '/points');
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
                return source && typeof source.title === 'string' && source.title.trim()
                    && typeof source.excerpt === 'string' && source.excerpt.trim();
            });
            if (!['answered','out_of_scope','no_answer'].includes(result.status) || typeof result.reply !== 'string'
                || !result.reply.trim() || !sourcesValid || (result.status === 'answered') !== (result.sources.length > 0)) {
                throw error('INVALID_CAMPUS_RESPONSE',502);
            }
            return result;
        }

        return {status:status,points:points,narration:narration,ask:ask,
            match:function (fix, signal) { return remote(base + '/geofences/match',fix,signal); },
            destroy:function () {
                disposed = true;
                waiting.forEach(function (done) { done(null,error('CAMPUS_REQUEST_ABORTED',0)); });
                if (bridge) bridge.onmessage = null;
            }};
    }

    root.CampusMobile = {create:create};
})(window);
