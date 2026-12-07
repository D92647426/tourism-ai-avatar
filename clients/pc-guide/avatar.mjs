import * as THREE from "three";
import {GLTFLoader} from "three/addons/loaders/GLTFLoader.js";
import {OrbitControls} from "three/addons/controls/OrbitControls.js";

export function mountAvatar(host, standIn) {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(32,1,.01,80);
  const renderer = new THREE.WebGLRenderer({alpha:true, antialias:false, powerPreference:"high-performance"});
  renderer.setPixelRatio(Math.min(devicePixelRatio,1.25));
  renderer.setClearColor(0,0);
  renderer.outputColorSpace=THREE.SRGBColorSpace;
  renderer.toneMapping=THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure=1.22;
  renderer.domElement.setAttribute("aria-label","本地三维数字人，可拖动旋转");
  host.append(renderer.domElement);
  const controls=new OrbitControls(camera,renderer.domElement);
  controls.enablePan=false;
  controls.minDistance=1.6;controls.maxDistance=10;
  controls.maxPolarAngle=Math.PI*0.65;
  scene.add(new THREE.HemisphereLight(0xffffff,0x567768,2.85));
  const key=new THREE.DirectionalLight(0xffecd5,2.6);key.position.set(3,5,4);scene.add(key);
  const fill=new THREE.DirectionalLight(0xd1ecff,1.3);fill.position.set(-4,2,-3);scene.add(fill);
  const disk=new THREE.Mesh(new THREE.CylinderGeometry(1.04,1.13,.065,44),
    new THREE.MeshStandardMaterial({color:0xb3d4c2,roughness:.88}));
  disk.position.y=-.055;scene.add(disk);
  let root, generation=0, pending=false, visible=false;
  function draw(){
    if(pending || !visible)return;
    pending=true;requestAnimationFrame(()=>{pending=false;renderer.render(scene,camera);});
  }
  function resize(){
    const {clientWidth:w,clientHeight:h}=host;
    if(!w || !h)return;
    camera.aspect=w/h;camera.updateProjectionMatrix();renderer.setSize(w,h,false);draw();
  }
  const observer=new ResizeObserver(resize);observer.observe(host);
  controls.addEventListener("change",draw);
  function free(object){
    object.traverse(o=>{
      o.geometry?.dispose();
      for(const m of (Array.isArray(o.material)?o.material:[o.material]).filter(Boolean)){
        for(const v of Object.values(m)) if(v?.isTexture)v.dispose();
        m.dispose();
      }
    });
  }
  const manager=new THREE.LoadingManager();
  manager.setURLModifier(url=>{
    if(!url.startsWith("blob:")&&!url.startsWith("data:")) throw new Error("此工具仅加载 GLB 内嵌纹理");
    return url;
  });
  const loader=new GLTFLoader(manager);
  return {
    async load(file){
      const current=++generation;
      const data=await file.arrayBuffer();
      const gltf=await loader.parseAsync(data,"");
      if(generation!==current){free(gltf.scene);return;}
      const original=gltf.scene;
      const bounds = new THREE.Box3().setFromObject(original);
      const size=bounds.getSize(new THREE.Vector3()), center=bounds.getCenter(new THREE.Vector3());
      const extent=Math.max(size.x,size.y,size.z);
      if(!Number.isFinite(extent)||extent<=0){free(original);throw new Error("模型没有可显示的网格");}
      if(root){scene.remove(root);free(root);}
      root=new THREE.Group();
      original.position.sub(new THREE.Vector3(center.x,bounds.min.y,center.z));
      root.add(original);
      root.scale.setScalar(2/extent);
      scene.add(root);
      camera.position.set(4.35,1.36,1.85);
      controls.target.set(0,Math.max(.42,size.y/extent),0);
      controls.update();
      host.dataset.modelAnimationClips=String(gltf.animations.length);
      standIn.hidden=true;visible=true;resize();draw();
    },
  };
}
