/* The mobile page keeps location narration and knowledge Q&A independent. */
(function () {
    'use strict';
    var byId = function (id) { return document.getElementById(id); };
    var input = byId('campusInput'), service = CampusMobile.create(window.CampusLan);
    var catalog, scene, environment, lab, localGuide, voice, activeQuestion, activeNarration, cloudVoice;
    var disposed = false, arrivalEnabled = false, serviceOnline = false, checking = false;
    var connectionProbe = null;
    var currentCard = null, queuedCard = null, manualPoint = null, failedQuestion = null;
    var greeting = '嗨，我是燕小北。今天在校园里，想做些什么？', lastReply = greeting;
    var avatar = CampusAvatar.create({canvas:byId('avatarCanvas'),fallback:byId('avatarFallback'),
        onChange:function () { if (actions) actions.refresh(); }});
    var wardrobe = CampusAppearance.create({avatar:avatar});
    var actions = CampusAvatarActions.create({avatar:avatar,getCatalog:function () { return catalog; },closePanel:wardrobe.close});
    var guide = CampusServerGuide.create({active:function () { return serviceOnline && arrivalEnabled && visible(); },
        match:service.match,onChange:function (point) {
            manualPoint = null;
            if (point) readNarration(point,false);
            else {
                cancelNarration();
                if (currentCard && currentCard.published) showCard(null);
            }
        }});

    function visible() { return !disposed && !document.hidden && window.CampusAppActive !== false; }
    function requestBusy() { return !environment || !!activeQuestion || disposed; }
    function canSpeak() {
        return visible() && !requestBusy() && !voice.busy() && !cloudVoice?.busy() && !lab.isOpen()
            && !(document.activeElement === input && input.value.trim());
    }

    function showCard(card) {
        currentCard = card; queuedCard = null;
        byId('arrivalCard').hidden = !card;
        if (!card) return;
        byId('arrivalTitle').textContent = card.title;
        byId('arrivalText').textContent = card.text;
        byId('arrivalIdentity').textContent = (card.simulated ? '模拟到点 · ' : '') + card.role
            + (card.quiet ? ' · 安静区域' : '');
        byId('arrivalReplay').hidden = !!card.quiet;
        byId('arrivalDetail').hidden = !card.localPlaceId;
        var link = byId('arrivalSource');
        link.hidden = typeof card.source !== 'string' || !card.source.startsWith('https://');
        if (!link.hidden) link.href = card.source;
    }

    function readQueuedCard() {
        if (!queuedCard || !canSpeak()) return;
        var card = queuedCard; queuedCard = null;
        if (card.motion) avatar.setAction(card.motion).catch(function () {});
        voice.speak(card.text);
    }

    function cancelNarration() {
        if (activeNarration) activeNarration.abort();
        activeNarration = null; queuedCard = null;
    }

    async function readNarration(point, manual) {
        if (!visible() || !arrivalEnabled || !serviceOnline) return;
        cancelNarration();
        var controller = new AbortController();
        activeNarration = controller;
        byId('publishedStatus').textContent = '正在取得讲解…';
        try {
            var data = await service.narration(point,controller.signal);
            if (activeNarration !== controller || !visible()) return;
            if (manual) manualPoint = point;
            var localPlace = scene.place(point);
            var card = {title:data.title,text:data.text,role:'发布讲解',published:true,
                localPlaceId:localPlace ? localPlace.id : null,
                quiet:!!localPlace && ['library','library-area'].includes(localPlace.category),
                motion:['study','dining','thinking','happy','hungry','confused'].includes(data.motion) ? data.motion : null};
            showCard(card);
            if (!card.quiet) { queuedCard = card; readQueuedCard(); }
            byId('publishedStatus').textContent = '';
        } catch (failure) {
            if (activeNarration === controller) byId('publishedStatus').textContent =
                failure.code === 'POINT_NOT_FOUND' ? '该点位已下架，可以刷新列表。' : '暂时取不到讲解，可以稍后再试。';
        } finally { if (activeNarration === controller) activeNarration = null; }
    }

    function saveDraft() {
        try { sessionStorage.setItem('campus-app-draft',input.value); } catch (_) {}
    }

    function updateControls() {
        cloudVoice?.refresh();
        byId('sendMessage').disabled = requestBusy();
        byId('voiceInput').disabled = requestBusy();
        byId('arrivalToggle').disabled = !environment;
        byId('openLocationLab').disabled = !lab;
        byId('cancelRequest').hidden = !activeQuestion;
        byId('retryRequest').hidden = !failedQuestion || !!activeQuestion;
        byId('reloadContext').disabled = checking;
        byId('reloadContext').textContent = checking ? '正在测试…' : '测试连接';
        byId('publishedControls').hidden = !arrivalEnabled || !serviceOnline || !byId('publishedPoint').options.length;
    }

    async function connect() {
        if (checking || disposed) return;
        checking = true; updateControls();
        var label = byId('appConnection'), select = byId('publishedPoint');
        var controller = new AbortController(); connectionProbe = controller;
        label.hidden = false; label.textContent = '正在检查校园服务…';
        var health = await service.checkConnection(controller.signal);
        if (disposed) return false;
        serviceOnline = health.ready;
        label.textContent = CampusMobile.connectionHint(health);
        var previousPoint = select.value;
        select.replaceChildren();
        if (serviceOnline) {
            try {
                var points = await service.points(controller.signal);
                if (disposed) return false;
                points.forEach(function (point) {
                    var option = CampusScene.element('option',point.name);
                    option.value = point.id; select.appendChild(option);
                });
                if (points.some(function (point) { return point.id === previousPoint; })) select.value = previousPoint;
            } catch (_) { /* The health check and Q&A do not require a published point. */ }
        }
        if (disposed) return false;
        checking = false; connectionProbe = null; updateControls();
        return serviceOnline;
    }

    function renderReply(reply, message) {
        lastReply = reply.reply;
        cloudVoice?.setAnswer(reply.status === 'answered' ? reply.reply : null);
        if (serviceOnline) byId('appConnection').textContent =
            reply.status === 'answered' ? '问答接口已返回带来源的回答' : '问答接口已响应 · 试一个校园问题验证资料';
        byId('campusReply').replaceChildren(CampusScene.element('span',reply.reply,'reply-text'));
        byId('replyMode').textContent = {answered:'知识库回答',out_of_scope:'超出导览范围',no_answer:'资料不足'}[reply.status];
        var evidence = byId('referenceLinks'); evidence.replaceChildren();
        if (reply.sources.length) {
            var details = CampusScene.element('details');
            details.appendChild(CampusScene.element('summary','查看回答依据（' + reply.sources.length + '）'));
            reply.sources.forEach(function (source) {
                var item = CampusScene.element('p');
                item.appendChild(CampusScene.element('strong',source.title));
                item.appendChild(document.createTextNode('　' + source.excerpt));
                details.appendChild(item);
            });
            evidence.appendChild(details);
        }
        byId('greeting').textContent = '我陪你一起看看。';
        actions.complete({reply:reply.reply,sceneAction:{type:'KEEP_SCENE'}},message);
    }

    function cancelQuestion(restore) {
        if (activeQuestion) {
            var pending = activeQuestion; activeQuestion = null; pending.controller.abort();
            if (restore && !input.value) { input.value = pending.message; saveDraft(); }
            actions.failed(); voice.activity('idle');
        }
        updateControls();
    }

    async function submit(value) {
        var message = String(value || '').trim();
        if (requestBusy() || !message || Array.from(message).length > 500) return;
        if (!serviceOnline) {
            if (!input.value) { input.value = message; saveDraft(); }
            failedQuestion = message;
            byId('requestStatus').textContent = '草稿已保留。请先填写服务地址并点「测试连接」。';
            updateControls();
            return;
        }
        var controller = new AbortController();
        activeQuestion = {message:message,controller:controller}; failedQuestion = null;
        if (input.value.trim() === message) { input.value = ''; saveDraft(); }
        byId('userMessage').textContent = '你说 ' + message; byId('userMessage').hidden = false;
        byId('requestStatus').textContent = '正在查找导览资料…';
        cloudVoice?.stop(); actions.begin(message); voice.stop(); voice.activity('thinking'); updateControls();
        var point = environment.snapshot().simulated ? null : manualPoint || guide.current();
        try {
            var result = await service.ask(message,point,controller.signal);
            if (!activeQuestion || activeQuestion.controller !== controller || disposed) return;
            activeQuestion = null;
            renderReply(result,message); byId('requestStatus').textContent = '';
            if (!cloudVoice) voice.speak(lastReply);
        } catch (failure) {
            if (!activeQuestion || activeQuestion.controller !== controller || disposed) return;
            activeQuestion = null; failedQuestion = message;
            if (!input.value) { input.value = message; saveDraft(); }
            actions.failed(); voice.activity('idle');
            byId('requestStatus').textContent = CampusMobile.questionFailureHint(failure);
        } finally { updateControls(); }
    }

    function onEnvironment(snapshot, gps) {
        scene.updateEnvironment(snapshot);
        if (lab) lab.update(snapshot);
        if (localGuide) localGuide.update(snapshot);
        guide.update({simulated:snapshot.simulated,position:gps});
        readQueuedCard();
    }

    async function localJson(path) {
        var response = await fetch(path);
        if (!response.ok) throw new Error('campus-asset-unavailable');
        return response.json();
    }

    async function initialize() {
        try {
            catalog = await localJson('/offline/campus/catalog.json');
            if (disposed) return;
            scene = CampusScene.create({catalog:catalog,onChoice:submit,getEnvironment:function () { return environment.snapshot(); }});
            voice = CampusVoice.create({avatar:avatar,get:function () { return Promise.resolve({voiceType:'auto'}); },
                onActivity:readQueuedCard,isRequestBusy:requestBusy,readDraft:function () { return input.value; },
                onDraft:function (value) { input.value = value.slice(0,500); saveDraft(); },onSubmit:submit});
            cloudVoice = CampusCloudVoice.create({service:service,online:function(){return serviceOnline;},
                busy:requestBusy,draft:function(){return input.value;},
                setDraft:function(text){input.value=Array.from(text).slice(0,500).join('');saveDraft();},
                canPlay:voice.canPlay,stopSystem:voice.stop,state:voice.activity,cloudSpeaking:voice.cloudSpeaking});
            environment = CampusEnvironment.create({catalog:catalog,get:function () { return Promise.resolve({status:'unavailable'}); },
                onBoundary:function () {
                    cloudVoice?.stop(); cancelQuestion(true); cancelNarration(); manualPoint = null; guide.reset(); showCard(null); return true;
                },isBusy:function () { return requestBusy() || !!input.value.trim() || voice.busy() || !!lab && lab.isOpen(); },
                onEnvironment:onEnvironment,onQuiet:voice.setQuiet,onAccept:submit});
            lab = CampusLocationLab.create({catalog:catalog,environment:environment,onState:function () { environment.update(); }});
            environment.setContext({contextRevision:0,campusId:'pingleyuan'});
            updateControls();
            var assets = await Promise.all([localJson('/media/campus/arrival-narration.json'),localJson('/media/campus/campus-map-points.json')]);
            if (disposed) return;
            localGuide = CampusArrivalGuide.create({catalog:catalog,document:assets[0],references:assets[1],
                show:function (card) { if (card || !currentCard || !currentCard.published) showCard(card); },
                isVisible:visible,canPlay:canSpeak,play:voice.speak});
            localGuide.setProfile(byId('arrivalAudience').value);
            localGuide.setEnabled(arrivalEnabled);
            localGuide.update(environment.snapshot());
        } catch (_) {
            byId('requestStatus').textContent = '内置校园资料暂不可用，请重新打开 App。';
        }
    }

    try { input.value = sessionStorage.getItem('campus-app-draft') || ''; } catch (_) {}
    byId('campusForm').addEventListener('submit',function (event) { event.preventDefault(); submit(input.value); });
    input.addEventListener('keydown',function (event) {
        if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); submit(input.value); }
    });
    input.addEventListener('input',function () { saveDraft(); if (voice) voice.cancelRecognition(); });
    byId('cancelRequest').addEventListener('click',function () {
        cancelQuestion(true); byId('requestStatus').textContent = '已取消等待。';
    });
    byId('retryRequest').addEventListener('click',async function () {
        if (checking || activeQuestion || !failedQuestion) return;
        var pending = failedQuestion;
        if (!serviceOnline && !(await connect())) return;
        if (failedQuestion === pending) submit(pending);
    });
    byId('reloadContext').addEventListener('click',connect);
    byId('arrivalToggle').addEventListener('click',function () {
        if (!environment) return;
        arrivalEnabled = !arrivalEnabled;
        byId('arrivalToggle').setAttribute('aria-pressed',String(arrivalEnabled));
        byId('arrivalToggle').textContent = arrivalEnabled ? '讲解已开启' : '到点讲解';
        byId('arrivalControls').hidden = !arrivalEnabled;
        if (!arrivalEnabled) { cancelNarration(); guide.reset(); manualPoint = null; showCard(null); }
        if (localGuide) localGuide.setEnabled(arrivalEnabled);
        environment.setGuideTracking(arrivalEnabled);
        environment.update(); updateControls();
    });
    byId('arrivalAudience').addEventListener('change',function () {
        if (localGuide) localGuide.setProfile(byId('arrivalAudience').value);
    });
    byId('playPublishedPoint').addEventListener('click',function () {
        readNarration(byId('publishedPoint').value,true);
    });
    byId('arrivalReplay').addEventListener('click',function () {
        if (currentCard && !currentCard.quiet && canSpeak()) {
            queuedCard = currentCard; readQueuedCard();
        }
    });
    byId('arrivalDismiss').addEventListener('click',function () {
        if (localGuide && currentCard && !currentCard.published) localGuide.dismiss();
        else showCard(null);
    });
    byId('arrivalDetail').addEventListener('click',function () {
        if (currentCard && currentCard.localPlaceId) {
            scene.render({sceneAction:{type:'SHOW_PLACE',placeIds:[currentCard.localPlaceId]},context:environment.snapshot()});
        }
    });
    ['stopSpeech','soundToggle','voiceInput'].forEach(function(id){
        byId(id).addEventListener('click',function(){
            if(cloudVoice?.busy()) cloudVoice.stop();
        },true);
    });
    byId('replaySpeech').addEventListener('click',function () {
        if (!requestBusy()) { cloudVoice?.stop(); voice.stop(); voice.speak(lastReply); }
    });
    byId('newConversation').addEventListener('click',function () {
        if (requestBusy()) return;
        cloudVoice?.setAnswer(null); voice.stop(); actions.reset(); scene.clear(); failedQuestion = null;
        lastReply = greeting; byId('greeting').textContent = greeting;
        byId('campusReply').textContent = '想去哪里，或有什么事要办？';
        byId('referenceLinks').replaceChildren(); byId('userMessage').hidden = true;
        byId('replyMode').textContent = ''; byId('requestStatus').textContent = ''; updateControls();
    });
    function onVisibility() {
        if (!visible()) { guide.suspend(); cancelNarration(); if (!cloudVoice?.awaitingPermission?.()) cloudVoice?.stop(); }
    }
    document.addEventListener('visibilitychange',onVisibility);
    window.addEventListener('campus-app-visibility',onVisibility);
    window.addEventListener('pagehide',function () {
        disposed = true; if (connectionProbe) connectionProbe.abort();
        cloudVoice?.stop(); cancelQuestion(true); cancelNarration(); guide.reset(); service.destroy();
        if (lab) lab.destroy(); if (environment) environment.destroy(); if (scene) scene.destroy();
        if (voice) voice.destroy(); actions.destroy(); wardrobe.destroy(); avatar.destroy();
    });
    setTimeout(function () {
        if (disposed) return;
        byId('conversation').hidden = false; byId('campusControls').hidden = false;
        if (voice && !activeQuestion) voice.speak(greeting);
    },1400);
    updateControls(); initialize(); connect();
})();
