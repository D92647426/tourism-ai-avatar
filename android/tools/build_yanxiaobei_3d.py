"""Generate a lightweight, self-contained, static Yanxiaobei GLB (stdlib only)."""
import json, math, struct, zlib
from pathlib import Path
from array import array

PALETTE = {
    "skin":"ffcfb8","ear":"f7ac9d","blush":"f99b9e","mouth":"a74865",
    "hair":"855276","shade":"573553","hair_hi":"a46b92","hair_light":"b47ea3",
    "wing":"55465f","feather":"71617d","feather_hi":"928299",
    "white":"fff4f1","cuff":"d9d5ee","eye_white":"fff9fa","lash":"2e2037",
    "iris":"8250a2","iris_low":"ad73bf","pupil":"2e2043",
    "denim":"2577d1","denim_dark":"20549d","denim_light":"4e97eb",
    "gold":"ffc83d","gold_shade":"d89322","sole":"e7e1f6"
}
V,N,U,I=array('f'),array('f'),array('f'),array('I')
def uvkey(c):
    i=list(PALETTE).index(c)
    return ((i%8+.5)/8,(i//8+.5)/4)
def norm(v):
    m=math.sqrt(sum(x*x for x in v)) or 1
    return tuple(x/m for x in v)
def add(v,n,c):
    j=len(V)//3; V.extend(v);N.extend(norm(n));U.extend(uvkey(c));return j
def plus(a,b):return tuple(x+y for x,y in zip(a,b))
def mul(a,b):return tuple(x*b for x in a)
def diff(a,b):return plus(a,mul(b,-1))
def cross(a,b):return (a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0])
def ell(c,r,col,rot=0,nu=26,nv=14):
    off=len(V)//3
    co,si=math.cos(rot),math.sin(rot)
    def twist(x,y,z):return (co*x-si*y,si*x+co*y,z)
    for j in range(nv+1):
        phi=math.pi*j/nv
        for k in range(nu):
            t=2*math.pi*k/nu
            q=(math.sin(phi)*math.cos(t),math.cos(phi),math.sin(phi)*math.sin(t))
            add(plus(c,twist(*(a*b for a,b in zip(q,r)))),twist(*(a/b for a,b in zip(q,r))),col)
    for j in range(nv):
        for k in range(nu):
            a=off+j*nu+k;b=off+j*nu+(k+1)%nu
            I.extend((a,a+nu,b,b,a+nu,b+nu))
def sweep(points,radii,col,oval=1,steps=6,sides=12):
    off=len(V)//3
    centers=[]; widths=[]
    for i in range(len(points)-1):
        p0,p1,p2,p3=(points[min(len(points)-1,max(0,i+j))] for j in [-1,0,1,2])
        for j in range(steps):
            u=j/steps
            centers.append(tuple(.5*(2*b+(-a+c)*u+(2*a-5*b+4*c-d)*u*u+(-a+3*b-3*c+d)*u*u*u) for a,b,c,d in zip(p0,p1,p2,p3)))
            widths.append(radii[i]*(1-u)+radii[i+1]*u)
    centers.append(points[-1]);widths.append(radii[-1])
    for i,(c,r) in enumerate(zip(centers,widths)):
        t=norm(diff(centers[min(i+1,len(centers)-1)],centers[max(0,i-1)]))
        e=norm(cross(t,(0,0,1) if abs(t[2])<.9 else (0,1,0))); f=cross(t,e)
        for j in range(sides):
            a=2*math.pi*j/sides
            offset=plus(mul(e,math.cos(a)),mul(f,math.sin(a)*oval))
            n=plus(mul(e,math.cos(a)),mul(f,math.sin(a)/oval))
            add(plus(c,mul(offset,r)),n,col)
    for k in range(len(centers)-1):
        for j in range(sides):
            a=off+k*sides+j;b=off+k*sides+(j+1)%sides
            I.extend((a,b,a+sides,b,b+sides,a+sides))
def pattern(points,col,r=.015):
    sweep(points,[r]*len(points),col,steps=4,sides=8)

# The reference's dark feather wings fan behind the shoulders, separately in 3D.
for s in (-1,1):
    ell((s*.39,1.14,-.245),(.29,.40,.115),"wing",s*.40)
    for j,(tip,y,r) in enumerate([(.91,1.18,.120),(.98,.91,.116),(.88,.70,.105),(.71,.64,.088)]):
        sweep([(s*.36,1.29,-.20-j*.018),(s*(.60+j*.025),1.24-j*.073,-.25-j*.015),(s*tip,y,-.21-j*.045)],
              [.081,r,.006],("feather_hi" if j==0 else "feather" if j<3 else "wing"),.62)
# Cuffs, shorts, shoes, sleeves, wristbands and small mitten digits.
ell((0,1.21,0),(.36,.40,.265),"white")
ell((0,.995,.025),(.38,.262,.27),"denim")
ell((0,1.43,.015),(.169,.18,.15),"skin")
for s in (-1,1):
    x=s*.207
    ell((x,.63,.03),(.127,.24,.127),"skin")
    ell((x,.45,.04),(.131,.142,.128),"white")
    ell((x,.526,.044),(.134,.029,.132),"denim")
    ell((x,.79,.012),(.202,.158,.262),"denim")
    ell((x,.697,.020),(.187,.039,.248),"cuff")
    ell((x,.239,.136),(.163,.093,.264),"sole")
    ell((x,.279,.141),(.164,.105,.265),"denim_dark")
    ell((x,.299,.273),(.142,.077,.146),"white")
    ell((x,.251,.170),(.17,.030,.262),"gold")
    for j in range(3):
        ell((x,.367-j*.009,.124+j*.031),(.091,.016,.018),"white")
    ell((s*.354,1.282,.015),(.151,.166,.175),"white",s*.55)
    sweep([(s*.397,1.233,.028),(s*.48,1.109,.061),(s*.55,.995,.086)],[.096,.100,.085],"skin")
    ell((s*.556,.987,.089),(.112,.062,.101),"wing",s*.48)
    ell((s*.565,.970,.093),(.112,.023,.104),"gold",s*.48)
    ell((s*.615,.917,.089),(.109,.124,.101),"skin",s*.54)
    ell((s*.556,.918,.161),(.042,.052,.047),"skin")
    ell((s*.165,1.268,.206),(.063,.209,.041),"denim",s*.12)
    ell((s*.177,1.168,.293),(.066,.051,.025),"gold_shade")
    ell((s*.177,1.179,.313),(.060,.045,.016),"gold")
    ell((s*.177,1.183,.325),(.031,.022,.009),"denim_dark")
    ell((s*.295,.958,.236),(.049,.047,.024),"gold")
ell((0,1.065,.246),(.267,.201,.075),"denim")
ell((0,1.071,.299),(.218,.151,.030),"denim_light")
ell((0,1.061,.320),(.192,.126,.020),"denim")
# raised B badge on the overalls
def letter_b(x,y,z,scale,col):
    def pt(a,b):return (x+scale*a,y+scale*b,z)
    pattern([pt(0,0),pt(0,1)],col,scale*.10)
    pattern([pt(0,.99),pt(.38,1),pt(.58,.85),pt(.44,.57),pt(0,.51),pt(.47,.53),pt(.68,.34),pt(.57,.09),pt(.32,0),pt(0,0)],col,scale*.096)
letter_b(-.055,1.000,.344,.125,"white")

# Face, cheek relief, violet iris highlights, and curved closed-volume hair locks.
ell((0,2.083,-.132),(.680,.599,.492),"shade",nu=44,nv=24)
ell((0,2.115,-.089),(.667,.566,.468),"hair",nu=44,nv=24)
ell((0,1.992,.106),(.573,.455,.443),"skin",nu=48,nv=26)
for s in (-1,1):
    ell((s*.535,1.866,.105),(.131,.145,.119),"skin", -s*.15)
    ell((s*.604,1.857,.179),(.063,.087,.051),"ear", -s*.15)
    ell((s*.196,1.965,.501),(.152,.166,.047),"lash",s*.10)
    ell((s*.195,1.957,.529),(.133,.144,.045),"eye_white",s*.10)
    ell((s*.177,1.959,.562),(.103,.126,.028),"iris",s*.06)
    ell((s*.176,1.908,.577),(.079,.058,.021),"iris_low")
    ell((s*.175,1.970,.589),(.057,.071,.018),"pupil")
    ell((s*.155,2.012,.605),(.033,.031,.012),"eye_white")
    ell((s*.204,1.977,.605),(.012,.013,.008),"white")
    ell((s*.331,1.813,.425),(.089,.042,.016),"blush",s*.10)
    for j in range(3):
        xx=s*(.285+j*.032)
        pattern([(xx,1.787,.456-.026*j),(xx+s*.011,1.818,.458-.026*j)],"ear",.008)
    pattern([(s*.10,2.123,.537),(s*.188,2.145,.526),(s*.265,2.127,.500)],"shade",.014)
ell((0,1.867,.535),(.053,.047,.031),"skin")
pattern([(-.067,1.780,.494),(-.035,1.760,.493),(0,1.754,.491),(.036,1.760,.493),(.068,1.781,.494)],"mouth",.010)
for s in (-1,1):
    for j in range(3):
        sweep([(s*(.31+j*.076),2.50-j*.104,-.015),(s*(.57+j*.042),2.29-j*.165,.135-j*.068),(s*(.65+j*.038),2.04-j*.183,.122-j*.070),(s*(.79-j*.06),1.99-j*.188,.09-j*.06)],
              [.098,.171,.121,.005],"hair_hi" if j==0 else "hair",.76)
    sweep([(s*.40,2.46,.12),(s*.554,2.247,.28),(s*.554,1.965,.32),(s*.425,1.804,.303)],[.123,.148,.109,.006],"hair",.73)
# Frontal bangs in asymmetric overlapping, tapered locks.
for pts,r,c in [
   ([(-.14,2.574,.058),(-.335,2.467,.261),(-.421,2.282,.422),(-.503,2.090,.325)],[.117,.173,.128,.005],"hair_hi"),
   ([(-.045,2.573,.13),(-.214,2.441,.40),(-.267,2.297,.524),(-.310,2.155,.494)],[.127,.163,.113,.006],"hair"),
   ([(.062,2.581,.10),(-.020,2.45,.414),(-.019,2.255,.566),(.111,2.061,.510)],[.104,.164,.124,.005],"hair_hi"),
   ([(.12,2.572,.09),(.226,2.454,.393),(.303,2.269,.498),(.359,2.132,.411)],[.108,.154,.116,.005],"hair"),
   ([(.18,2.536,.031),(.382,2.437,.266),(.478,2.24,.406),(.522,2.061,.341)],[.109,.162,.124,.005],"hair_hi")]:
    sweep(pts,r,c,.57)
# Signature large question-mark hair tuft.
sweep([(.014,2.545,-.047),(.225,2.685,-.049),(.319,2.885,-.05),(.211,3.059,-.056),(.023,3.083,-.032),(-.109,2.969,.015),(-.073,2.85,.067)],
      [.073,.106,.153,.154,.105,.061,.007],"hair_hi",.73,8,18)
sweep([(-.033,2.551,.063),(-.183,2.706,.082),(-.325,2.695,.094),(-.343,2.601,.112)],[.037,.071,.052,.005],"hair",.70)
for s in (-1,1):
    sweep([(s*.476,2.339,.425),(s*.522,2.281,.464),(s*.614,2.256,.355)],[.037,.050,.004],"white",.49)
    sweep([(s*.489,2.315,.430),(s*.517,2.228,.453),(s*.568,2.199,.390)],[.023,.036,.004],"cuff",.53)
letter_b(.388,2.35,.439,.135,"gold")
for i in range(5):
    t=2*math.pi*i/5
    ell((.522+.046*math.cos(t),2.421+.046*math.sin(t),.436),(.030,.030,.014),"white",nu=14,nv=9)
ell((.522,2.421,.451),(.029,.029,.015),"gold",nu=14,nv=9)

# Small embedded palette atlas: no external images, each tile has ample edge padding.
def chunk(tag,data):return struct.pack(">I",len(data))+tag+data+struct.pack(">I",zlib.crc32(tag+data)&0xffffffff)
colors=[bytes.fromhex(c) for c in PALETTE.values()]
rows=[]
for y in range(64):
    rows.append(b'\0'+b''.join(colors[i] if i<len(colors) else b'\xff\xff\xff' for x in range(128) for i in [(y//16)*8+x//16]))
png=b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack(">IIBBBBB",128,64,8,2,0,0,0))+chunk(b'IDAT',zlib.compress(b''.join(rows),9))+chunk(b'IEND',b'')
blob=bytearray(); views=[]
for raw,target in [(V.tobytes(),34962),(N.tobytes(),34962),(U.tobytes(),34962),(I.tobytes(),34963),(png,None)]:
    view=dict(buffer=0,byteOffset=len(blob),byteLength=len(raw))
    if target:view["target"]=target
    views.append(view);blob.extend(raw);blob.extend(b'\0'*(-len(blob)%4))
bounds=dict(min=[min(V[j::3]) for j in range(3)],max=[max(V[j::3]) for j in range(3)])
def acc(v,k,t,n,**ext):return dict(bufferView=v,componentType=k,type=t,count=n,**ext)
doc={"asset":{"version":"2.0","generator":"Yanxiaobei procedural 3D","extras":{"design":"Based on the project’s overalls Yanxiaobei concept; geometry and palette recreated locally."}},
     "scene":0,"scenes":[{"nodes":[0]}],"nodes":[{"name":"Yanxiaobei 3D","mesh":0}],
     "meshes":[{"primitives":[{"attributes":{"POSITION":0,"NORMAL":1,"TEXCOORD_0":2},"indices":3,"material":0}]}],
     "materials":[{"name":"Soft vinyl","doubleSided":True,"pbrMetallicRoughness":{"baseColorTexture":{"index":0},"roughnessFactor":.8,"metallicFactor":0}}],
     "samplers":[{"minFilter":9729,"magFilter":9729}],"textures":[{"sampler":0,"source":0}],
     "images":[{"bufferView":4,"mimeType":"image/png"}],
     "accessors":[acc(0,5126,"VEC3",len(V)//3,**bounds),acc(1,5126,"VEC3",len(N)//3),acc(2,5126,"VEC2",len(U)//2),acc(3,5125,"SCALAR",len(I))],
     "bufferViews":views,"buffers":[{"byteLength":len(blob)}]}
data=json.dumps(doc,ensure_ascii=False,separators=(',',':')).encode(); data+=b' '*(-len(data)%4)
out=Path(__file__).resolve().parents[1]/"campus-web"/"media"/"campus"/"yanxiaobei-3d.glb"
out.write_bytes(struct.pack("<III",0x46546c67,2,28+len(data)+len(blob))+struct.pack("<II",len(data),0x4e4f534a)+data+struct.pack("<II",len(blob),0x004e4942)+blob)
print(out.name,out.stat().st_size,"bytes;",len(I)//3,"triangles")