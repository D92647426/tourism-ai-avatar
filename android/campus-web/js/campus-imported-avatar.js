(function (root) {
    'use strict';
    const MiB = 1024 ** 2, JSON_CHUNK = 0x4e4f534a, BIN_CHUNK = 0x004e4942;
    function parse(bytes, maxBytes, maxFaces) {
        const d = new DataView(bytes);
        if (bytes.byteLength < 28 || bytes.byteLength > maxBytes || d.getUint32(0,true) !== 0x46546c67 ||
            d.getUint32(4,true) !== 2 || d.getUint32(8,true) !== bytes.byteLength) throw Error('不是有效的 GLB 2.0 文件。');
        const n = d.getUint32(12,true), bin = 28 + n;
        if (n > 4 * MiB || bin > bytes.byteLength || d.getUint32(16,true) !== JSON_CHUNK ||
            d.getUint32(bin-4,true) !== BIN_CHUNK || d.getUint32(bin-8,true) !== bytes.byteLength-bin) throw Error('GLB 数据不完整。');
        const doc = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes,20,n)));
        const p = doc.meshes?.[0]?.primitives?.[0];
        if (!p || doc.meshes.length !== 1 || doc.meshes[0].primitives.length !== 1 ||
            (p.mode !== undefined && p.mode !== 4) || p.extensions || doc.buffers?.length !== 1 ||
            doc.buffers[0].uri || doc.extensionsRequired?.length) throw Error('请导入自包含、未压缩的单网格三角面 GLB。');
        const int = (x) => Number.isSafeInteger(x) && x >= 0;
        function view(i, offset=0, length, stride) {
            const b=doc.bufferViews?.[i], start=b?.byteOffset??0;
            if (!b || b.buffer !== 0 || !int(start) || !int(b.byteLength) || !int(offset) ||
                start+b.byteLength > bytes.byteLength-bin || (b.byteStride && b.byteStride !== stride)) throw Error('不支持此 GLB 数据布局。');
            length ??= b.byteLength;
            if (!int(length) || offset+length > b.byteLength) throw Error('GLB 数据超出文件范围。');
            return new Uint8Array(bytes,bin+start+offset,length);
        }
        function attr(i, type, component, size) {
            const a=doc.accessors?.[i];
            if (!a || a.type !== type || a.componentType !== component || a.sparse || a.normalized ||
                !int(a.count) || a.count < 1) throw Error('不支持此 GLB 顶点格式。');
            return {a, data:view(a.bufferView,a.byteOffset??0,a.count*size,size)};
        }
        const pos=attr(p.attributes?.POSITION,'VEC3',5126,12);
        if (!pos.a.min?.every(Number.isFinite) || !pos.a.max?.every(Number.isFinite) ||
            pos.a.min.length!==3 || pos.a.max.length!==3 || !pos.a.max.every((v,i)=>v>=pos.a.min[i])) throw Error('缺少有效的模型边界。');
        const normals=p.attributes.NORMAL===undefined?null:attr(p.attributes.NORMAL,'VEC3',5126,12);
        const uv=p.attributes.TEXCOORD_0===undefined?null:attr(p.attributes.TEXCOORD_0,'VEC2',5126,8);
        if ([normals,uv].some(v=>v&&v.a.count!==pos.a.count)) throw Error('GLB 顶点数量不一致。');
        const component=doc.accessors?.[p.indices]?.componentType;
        const width=({5121:1,5123:2,5125:4})[component];
        const index=p.indices===undefined?null:width?attr(p.indices,'SCALAR',component,width):null;
        if(p.indices!==undefined && !index) throw Error('不支持此 GLB 索引格式。');
        const count=index?.a.count??pos.a.count;
        if(count%3 || count/3>maxFaces || pos.a.count>maxFaces*3) throw Error('模型面数超出此设备的预览限制，请先减面。');
        if(index) {
            const v=new DataView(index.data.buffer,index.data.byteOffset,index.data.byteLength);
            for(let i=0;i<count;i++) if((width===4?v.getUint32(i*4,true):width===2?v.getUint16(i*2,true):v.getUint8(i))>=pos.a.count) throw Error('GLB 顶点索引无效。');
        }
        const material=doc.materials?.[p.material]?.pbrMetallicRoughness;
        const tex=material?.baseColorTexture;
        let picture=null;
        if(tex) {
            const im=doc.images?.[doc.textures?.[tex.index]?.source];
            if (!uv || (tex.texCoord??0)!==0 || !im || im.uri || !['image/png','image/jpeg'].includes(im.mimeType)) throw Error('纹理须为内嵌 PNG 或 JPEG。');
            picture={data:view(im.bufferView),type:im.mimeType};
        }
        const tint=material?.baseColorFactor;
        return {pos,normals,uv,index,component,count,picture,tint:tint?.length===4&&tint.every(Number.isFinite)?tint:picture?[1,1,1,1]:[.78,.84,.95,1]};
    }
    const vertex='#version 300 es\nlayout(location=0) in vec3 pos; layout(location=1) in vec3 normal; layout(location=2) in vec2 uvIn; uniform float yaw; uniform float aspect; uniform vec3 center; uniform float scale; out vec2 uv; out vec3 n; vec3 turn(vec3 p){float x=cos(yaw)*p.x+sin(yaw)*p.z;float z=-sin(yaw)*p.x+cos(yaw)*p.z;return vec3(x,.996*p.y+.09*z,-.09*p.y+.996*z);} void main(){vec3 q=turn((pos-center)*scale);gl_Position=vec4(q.x/max(1.,aspect),q.y*min(1.,aspect),-q.z*.6,1.);n=turn(normal);uv=uvIn;}';
    const fragment='#version 300 es\nprecision mediump float; uniform sampler2D tex; uniform bool textured; uniform vec4 tint; in vec2 uv; in vec3 n; out vec4 color; void main(){vec4 base=textured?texture(tex,uv)*tint:tint;float light=.72+.28*max(0.,dot(normalize(n),normalize(vec3(-.4,.7,1.))));color=vec4(base.rgb*light,base.a);}';
    async function render(canvas, model, angle) {
        const gl=canvas.getContext('webgl2',{alpha:true,antialias:true});
        if(!gl) throw Error('当前设备未启用 WebGL 2。');
        const dispose=()=>gl.getExtension('WEBGL_lose_context')?.loseContext();
        try {
            function shader(type,code) {
                const s=gl.createShader(type);gl.shaderSource(s,code);gl.compileShader(s);
                if(!gl.getShaderParameter(s,gl.COMPILE_STATUS))throw Error('设备无法渲染 3D 模型。');
                return s;
            }
            const program=gl.createProgram();gl.attachShader(program,shader(gl.VERTEX_SHADER,vertex));gl.attachShader(program,shader(gl.FRAGMENT_SHADER,fragment));
            gl.linkProgram(program);if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw Error('设备无法渲染 3D 模型。');gl.useProgram(program);
            const u=(key)=>gl.getUniformLocation(program,key);
            gl.bindVertexArray(gl.createVertexArray());
            [[0,model.pos,3],[1,model.normals,3],[2,model.uv,2]].forEach(([i,val,k])=>{
                if (!val) { if (i===1) gl.vertexAttrib3f(i,0,0,1); return; }
                gl.bindBuffer(gl.ARRAY_BUFFER,gl.createBuffer());gl.bufferData(gl.ARRAY_BUFFER,val.data,gl.STATIC_DRAW);
                gl.vertexAttribPointer(i,k,gl.FLOAT,false,0,0);gl.enableVertexAttribArray(i);
            });
            if(model.index) {
                gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,gl.createBuffer());
                gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,model.index.data,gl.STATIC_DRAW);
            }
            const texture=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,texture);
            const white=new Uint8Array([255,255,255,255]);
            gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,1,1,0,gl.RGBA,gl.UNSIGNED_BYTE,white);
            if(model.picture) {
                const src=model.picture;
                const im=await root.createImageBitmap(new Blob([src.data],{type:src.type}));
                try{
                    const max=Math.min(4096,gl.getParameter(gl.MAX_TEXTURE_SIZE));
                    if(im.width>max||im.height>max)throw Error('纹理尺寸过大，请先缩小。');
                    gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,im);
                }finally{im.close();}
            }
            gl.generateMipmap(gl.TEXTURE_2D);gl.uniform1i(u('tex'),0);gl.uniform1i(u('textured'),model.picture?1:0);
            gl.uniform4fv(u('tint'),model.tint);
            const lo=model.pos.a.min, hi=model.pos.a.max, span=Math.max(...hi.map((v,i)=>v-lo[i]));
            if(!Number.isFinite(span)||span<=0)throw Error('模型没有可见体积。');
            gl.uniform3fv(u('center'),hi.map((v,i)=>v/2+lo[i]/2));gl.uniform1f(u('scale'),1.54/span);
            gl.enable(gl.DEPTH_TEST);
            const q=u('yaw'), aspect=u('aspect'), count=model.count, indexed=!!model.index, indexType=model.component;
            function draw(){
                const rect=canvas.getBoundingClientRect(), ratio=Math.min(1.5,root.devicePixelRatio||1);
                const w=Math.max(1,Math.round((rect.width||500)*ratio)),h=Math.max(1,Math.round((rect.height||500)*ratio));
                if(canvas.width!==w)canvas.width=w;if(canvas.height!==h)canvas.height=h;
                gl.viewport(0,0,w,h);gl.clearColor(0,0,0,0);gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
                gl.uniform1f(aspect,w/h);gl.uniform1f(q,angle);
                if(indexed)gl.drawElements(gl.TRIANGLES,count,indexType,0);else gl.drawArrays(gl.TRIANGLES,0,count);
                if(gl.getError()!==gl.NO_ERROR)throw Error('设备无法承载此模型，请换轻量版。');
            }
            draw();
            return {draw,rotate(value){angle+=value;draw();},dispose};
        } catch(e){dispose();throw e;}
    }
    function create(){
        const id=(s)=>root.document.getElementById(s);
        const host=id('characterHost'),input=id('avatarModelFile'),note=id('avatarModelStatus'),builtin=id('avatarModelBuiltin'),reset=id('avatarModelReset'), turn=id('avatarModelTurn');
        if(!host||!input||!note||!builtin||!reset||!turn)return;
        let current=null,seq=0,opening=null;
        const android=root.location.origin==='https://appassets.androidplatform.net';
        const maxBytes=(android?32:160)*MiB,maxFaces=android?500000:5500000;
        function status(s){note.textContent=s;}
        function dispose(item){
            if(!item)return;
            item.canvas.remove();
            item.view?.dispose();
        }
        function revert(){
            seq++;opening?.abort();opening=null;
            const old=current;current=null;host.classList.remove('using-imported-model');
            dispose(old);turn.disabled=true;reset.disabled=true;
            status('正在使用燕小北。');input.value='';
        }
        async function replace(name,read,yaw,budget=maxBytes,faces=maxFaces){
            const token=++seq; opening?.abort();
            const controller=new AbortController();opening=controller;
            status('正在加载 3D 模型…');
            const canvas=root.document.createElement('canvas');canvas.className='imported-avatar imported-avatar-pending';
            canvas.setAttribute('role','img');canvas.setAttribute('aria-label',name+' · 3D 模型');
            host.append(canvas);const next={canvas,view:null};
            try{
                const bytes=await read(controller.signal);
                if(token!==seq)return;
                next.view=await render(canvas,parse(bytes,budget,faces),typeof yaw==='function'?yaw(bytes):yaw);
                if(token!==seq)return;
                canvas.addEventListener('webglcontextlost',(event)=>{event.preventDefault();if(current===next){revert();status('3D 渲染已中断，已切回燕小北。');}});
                const previous=current;current=next;
                host.classList.add('using-imported-model');canvas.classList.remove('imported-avatar-pending');
                dispose(previous);turn.disabled=false;reset.disabled=false;
                status('已切换到 '+name+'。预览外观，语音仍正常播放；不做口型同步。');
            }catch(e){if(token===seq)status((e instanceof Error?e.message:'加载失败。')+' 原形象未变。');}
            finally{if(current!==next)dispose(next);if(token===seq)opening=null;}
        }
        if(android){
            input.parentElement.hidden=true;
            const native=id('avatarNativeModelPicker');native.hidden=false;
            const bridge=root.AndroidAvatarModel;
            native.disabled=!bridge || typeof bridge.pick!=='function';
            if(native.disabled)status('导入模型需要新版安卓客户端。');
            else{
                status('选择本机 GLB；原始企鹅较大，仅内存充足的设备可尝试。');
                native.addEventListener('click',()=>bridge.pick());
                root.onAvatarModelPicked=(path,allowed)=>{
                    if(typeof path!=='string'||!/^\/local-avatar\/[0-9a-f-]{36}$/.test(path))return;
                    const budget=allowed===160*MiB?160*MiB:32*MiB;
                    replace('本地 3D 模型',async signal=>{
                        const r=await fetch(path,{signal,cache:'no-store'});
                        if(r.status===413)throw Error('模型超过当前设备的本地预览预算。');
                        if(!r.ok)throw Error('无法读取所选文件。');
                        return r.arrayBuffer();
                    },bytes=>bytes.byteLength>32*MiB?-Math.PI/2:0,budget,budget>32*MiB?5500000:500000);
                };
            }
        }
        input.addEventListener('change',()=>{
            const file=input.files?.[0];input.value='';
            if(!file)return;
            if(!/\.glb$/i.test(file.name)||file.size>maxBytes){status('请选择符合大小限制的 .glb 文件。原形象未变。');return;}
            replace(file.name,()=>file.arrayBuffer(),0);
        });
        reset.addEventListener('click',revert);
        turn.addEventListener('click',()=>{try{current?.view.rotate(Math.PI/4);}catch(_){revert();status('3D 渲染已中断，已切回燕小北。');}});
        root.addEventListener('resize',()=>{try{current?.view.draw();}catch(_){revert();}});
        root.addEventListener('pagehide',(event)=>{if(!event.persisted)revert();});
        id('avatarModelYanxiaobei3d')?.addEventListener('click',()=>replace('人形燕小北 3D',async signal=>{
            const response=await fetch('/media/campus/yanxiaobei-3d.glb',{signal});
            if(!response.ok)throw Error('找不到人形燕小北的 3D 文件。');
            return response.arrayBuffer();
        },0));
        if(['127.0.0.1','localhost'].includes(root.location.hostname)){
            fetch('/local-model/penguin.glb',{method:'HEAD'}).then(r=>{
                if(r.ok && r.headers.get('content-type')?.startsWith('model/gltf-binary'))builtin.hidden=false;
            }).catch(()=>{});
            builtin.addEventListener('click',()=>replace('卡通企鹅',async signal=>{
                const r=await fetch('/local-model/penguin.glb',{signal});
                if(!r.ok||!r.headers.get('content-type')?.startsWith('model/gltf-binary')||Number(r.headers.get('content-length'))>maxBytes)throw Error('找不到本地企鹅模型。');
                return r.arrayBuffer();
            },-Math.PI/2));
        }
    }
    if(typeof module==='object'&&module.exports)module.exports={parse};else create();
})(typeof window==='undefined'?null:window);