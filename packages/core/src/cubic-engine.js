/* CUBIC / exact discrete puzzle state + perspective 3D mesh rasterizer. MIT.
 * From the user's cubic-source.zip, src/engine.js. ESM packaging only. */
const V={add:(a,b)=>a.map((v,i)=>v+b[i]),sub:(a,b)=>a.map((v,i)=>v-b[i]),mul:(a,s)=>a.map(v=>v*s),dot:(a,b)=>a.reduce((s,v,i)=>s+v*b[i],0),cross:(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]],unit:a=>{const d=Math.hypot(...a)||1;return a.map(v=>v/d)}};
const FACES={R:[0,1,-1],L:[0,-1,1],U:[1,1,-1],D:[1,-1,1],F:[2,1,-1],B:[2,-1,1],M:[0,0,1],E:[1,0,1],S:[2,0,-1]};
const NORMALS=[[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]];
const FACE_IDS=['R','L','U','D','F','B'];
const PALETTES={classic:{R:'#e8404b',L:'#ff8a2c',U:'#f4f4ef',D:'#ffd448',F:'#21bb78',B:'#4385f2'},porcelain:{R:'#dc827f',L:'#e8ac78',U:'#f2eee7',D:'#e9d691',F:'#79bfa9',B:'#83a3d8'},jewel:{R:'#c82d52',L:'#ef8538',U:'#d8e6ef',D:'#eab944',F:'#16a895',B:'#5470dc'}};
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
function rotate(p,axis,a){const c=Math.cos(a),s=Math.sin(a),q=p.slice(),i=(axis+1)%3,j=(axis+2)%3;q[i]=p[i]*c-p[j]*s;q[j]=p[i]*s+p[j]*c;return q;}
function quarter(p,axis,sign){const q=p.slice(),i=(axis+1)%3,j=(axis+2)%3;q[i]=-p[j]*sign;q[j]=p[i]*sign;return q;}
function parse(m){const f=FACES[m[0]];if(!f||!/^([RLUDFBMES])('?|2)$/.test(m))throw Error('Invalid move '+m);return {axis:f[0],layer:f[1],sign:f[2]*(m.endsWith("'")?-1:1),count:m.endsWith('2')?2:1};}
function inverse(m){return m.endsWith('2')?m:m.endsWith("'")?m[0]:m+"'";}
function notation(axis,layer,sign){const f=Object.keys(FACES).find(k=>FACES[k][0]===axis&&FACES[k][1]===layer);return f+(FACES[f][2]===sign?'':"'");}
function simplify(moves){const stack=[];for(const m of moves){const k=m[0],n=m.endsWith('2')?2:m.endsWith("'")?3:1,last=stack[stack.length-1];if(last&&last[0]===k){last[1]=(last[1]+n)%4;if(!last[1])stack.pop();}else stack.push([k,n]);}return stack.map(([k,n])=>k+(n===2?'2':n===3?"'":''));}
function scramble(n=22,rng=Math.random){const out=[];let prev=-1;for(let i=0;i<n;i++){const faces=FACE_IDS.filter(k=>FACES[k][0]!==prev),k=faces[Math.floor(rng()*faces.length)];prev=FACES[k][0];out.push(k+['',"'",'2'][Math.floor(rng()*3)]);}return out;}
class Cube{
 constructor(){this.reset();}
 reset(){this.cubies=[];for(let x=-1;x<=1;x++)for(let y=-1;y<=1;y++)for(let z=-1;z<=1;z++){if(!x&&!y&&!z)continue;const p=[x,y,z];this.cubies.push({id:[x,y,z].join(','),p,stickers:NORMALS.flatMap((n,i)=>V.dot(n,p)===1?[{n:n.slice(),color:FACE_IDS[i]}]:[])});}}
 apply(m){const {axis,layer,sign,count}=parse(m);for(const c of this.cubies){if(c.p[axis]!==layer)continue;for(let i=0;i<count;i++){c.p=quarter(c.p,axis,sign);for(const s of c.stickers)s.n=quarter(s.n,axis,sign);}}}
 solved(){return NORMALS.every(n=>{const a=this.cubies.flatMap(c=>c.stickers.filter(s=>V.dot(s.n,n)===1));return a.length===9&&a.every(s=>s.color===a[0].color);});}
 progress(){let n=0;for(const normal of NORMALS){const a=this.cubies.filter(c=>V.dot(c.p,normal)===1);const center=a.find(c=>c.p.filter(Boolean).length===1)?.stickers.find(s=>V.dot(s.n,normal)===1)?.color;for(const c of a)if(c.stickers.some(s=>V.dot(s.n,normal)===1&&s.color===center))n++;}return n;}
 snapshot(){return this.cubies.map(c=>[c.id,c.p.join(','),c.stickers.map(s=>s.color+':'+s.n.join(',')).join('|')].join('/')).join(';');}
 net(){const result={};for(const [i,n] of NORMALS.entries()){const face=FACE_IDS[i],up=face==='U'?[0,0,-1]:face==='D'?[0,0,1]:[0,1,0],right=V.cross(up,n),arr=Array(9).fill('U');for(const c of this.cubies){const s=c.stickers.find(s=>V.dot(s.n,n)===1);if(s){const col=V.dot(c.p,right)+1,row=1-V.dot(c.p,up);arr[row*3+col]=s.color;}}result[face]=arr;}return result;}
}
// Convex bevel mesh, with separate face surfaces and physically oriented chamfers.
const H=.477, B=.065, I=H-B, SPACING=1.006;
function basis(n){const u=Math.abs(n[1])===1?[1,0,0]:V.unit(V.cross([0,1,0],n));return [u,V.cross(n,u)];}
function plane(n,u,v,d,x,y){return V.add(V.mul(n,d),V.add(V.mul(u,x),V.mul(v,y)));}
const MESH=[];
for(const n of NORMALS){const [u,v]=basis(n);MESH.push({n,kind:'face',points:[[-I,-I],[I,-I],[I,I],[-I,I]].map(([x,y])=>plane(n,u,v,H,x,y)),u,v});}
for(let axis=0;axis<3;axis++){const a=(axis+1)%3,b=(axis+2)%3;for(const s of [-1,1])for(const t of [-1,1]){const n=[0,0,0];n[a]=s;n[b]=t;const pts=[];for(const [e,k] of [[-1,0],[1,0],[1,1],[-1,1]]){const p=[0,0,0];p[axis]=e*I;p[a]=s*(k?I:H);p[b]=t*(k?H:I);pts.push(p);}MESH.push({n:V.unit(n),kind:'edge',points:pts});}}
for(const x of [-1,1])for(const y of [-1,1])for(const z of [-1,1])MESH.push({n:V.unit([x,y,z]),kind:'corner',points:[[x*H,y*I,z*I],[x*I,y*H,z*I],[x*I,y*I,z*H]]});
function rounded(n,u,v,half,r,d){const p=[];for(let q=0;q<4;q++){const angle=q*Math.PI/2, cx=Math.cos(angle+Math.PI/4)*(half-r)*Math.SQRT2,cy=Math.sin(angle+Math.PI/4)*(half-r)*Math.SQRT2;for(let k=0;k<=5;k++){const a=angle+k*Math.PI/10;p.push(plane(n,u,v,d,cx+Math.cos(a)*r,cy+Math.sin(a)*r));}}return p;}
for(const f of MESH)if(f.kind==='face'){f.rim=rounded(f.n,f.u,f.v,.405,.075,H+.004);f.sticker=rounded(f.n,f.u,f.v,.384,.065,H+.010);}
const hex=h=>[parseInt(h.slice(1,3),16),parseInt(h.slice(3,5),16),parseInt(h.slice(5,7),16)];
const rgb=(a,k=1,add=0)=>'rgb('+a.map(x=>Math.round(clamp(x*k+add,0,255))).join(',')+')';
class Renderer{
 constructor(canvas,cube){this.canvas=canvas;this.ctx=canvas.getContext('2d',{alpha:true});this.cube=cube;this.yaw=.59;this.pitch=.46;this.distance=8.6;this.target={yaw:this.yaw,pitch:this.pitch,distance:this.distance};this.palette='classic';this.quality='auto';this.w=1;this.h=1;this.dpr=1;this.pickables=[];this.hover=null;this.dirty=true;this.active=null;this.resize();}
 resize(){const r=this.canvas.getBoundingClientRect();const d=this.quality==='eco'?1:this.quality==='sharp'?Math.min(devicePixelRatio||1,3):Math.min(devicePixelRatio||1,2);this.w=Math.max(1,r.width);this.h=Math.max(1,r.height);this.dpr=d;this.canvas.width=Math.round(this.w*d);this.canvas.height=Math.round(this.h*d);this.dirty=true;}
 setQuality(q){this.quality=q;this.resize();}
 setView(y=.59,p=.46,d=8.6){this.target={yaw:y,pitch:p,distance:d};this.dirty=true;}
 orbit(dx,dy){this.target.yaw-=dx*.008;this.target.pitch=clamp(this.target.pitch+dy*.008,-1.47,1.47);this.dirty=true;}
 zoom(delta){this.target.distance=clamp(this.target.distance*Math.exp(delta),5.9,15);this.dirty=true;}
 update(dt,reduced=false){const f=reduced?1:1-Math.exp(-dt/65);let changed=false;for(const k of ['yaw','pitch','distance']){const d=this.target[k]-this[k];if(Math.abs(d)>.00015){this[k]+=d*f;changed=true;}else this[k]=this.target[k];}if(changed)this.dirty=true;return changed;}
 camera(){const {yaw:y,pitch:p,distance:d}=this;this.eye=[Math.sin(y)*Math.cos(p)*d,Math.sin(p)*d,Math.cos(y)*Math.cos(p)*d];this.view=V.unit(this.eye);this.right=[Math.cos(y),0,-Math.sin(y)];this.up=V.cross(this.view,this.right);this.focal=Math.min(this.w,Math.max(120,this.h-(this.h<340?90:108)))*1.62;this.cx=this.w/2;this.cy=(this.h-(this.h<340?66:76))*.5+10;}
 project(p){const z=this.distance-V.dot(p,this.view),k=this.focal/Math.max(.15,z);return [this.cx+V.dot(p,this.right)*k,this.cy-V.dot(p,this.up)*k,z];}
 path(pts){const c=this.ctx;c.beginPath();c.moveTo(pts[0][0],pts[0][1]);for(let i=1;i<pts.length;i++)c.lineTo(pts[i][0],pts[i][1]);c.closePath();}
 render(active=null){this.active=active;this.camera();const c=this.ctx;c.setTransform(this.dpr,0,0,this.dpr,0,0);c.clearRect(0,0,this.w,this.h);const unit=this.focal/this.distance,shadowY=this.cy+unit*1.95;
 c.save();c.translate(this.cx,shadowY);c.scale(1,.24);const g=c.createRadialGradient(0,0,unit*.1,0,0,unit*2.35);g.addColorStop(0,'rgba(0,0,0,.82)');g.addColorStop(.48,'rgba(0,0,0,.42)');g.addColorStop(1,'rgba(0,0,0,0)');c.fillStyle=g;c.fillRect(-unit*2.5,-unit*2.5,unit*5,unit*5);c.restore();
 const polys=[],colors=PALETTES[this.palette]||PALETTES.classic,light=V.unit([-.55,.95,1.15]),fill=V.unit([.8,-.25,.4]);
 for(const cubie of this.cube.cubies){const moving=active&&cubie.p[active.axis]===active.layer;const tr=p=>moving?rotate(p,active.axis,active.angle):p;const center=V.mul(cubie.p,SPACING),world=p=>tr(V.add(center,p));
  for(const f of MESH){const n=tr(f.n),mid=world(V.mul(f.n,H));if(V.dot(n,V.sub(this.eye,mid))<=.001)continue;const points=f.points.map(p=>this.project(world(p))),depth=points.reduce((s,p)=>s+p[2],0)/points.length;const sticker=f.kind==='face'?cubie.stickers.find(s=>V.dot(s.n,f.n)===1):null;polys.push({points,depth,n,f,world,cubie,sticker,mid});}}
 polys.sort((a,b)=>b.depth-a.depth);this.pickables=[];
 for(const p of polys){const {points,n,f,sticker,cubie,world,mid}=p;const lit=Math.max(0,V.dot(n,light)),bounce=Math.max(0,V.dot(n,fill)),fresnel=Math.pow(1-Math.max(0,V.dot(n,V.unit(V.sub(this.eye,mid)))),2);let shade=13+lit*15+bounce*9+(f.kind==='face'?0:10)+fresnel*11;
 this.path(points);c.fillStyle=rgb([shade*.85,shade*.94,shade*1.12]);c.fill();c.strokeStyle='rgba(6,8,11,.62)';c.lineWidth=.36;c.stroke();
 if(sticker){const rim=f.rim.map(v=>this.project(world(v))),face=f.sticker.map(v=>this.project(world(v)));const color=hex(colors[sticker.color]),factor=.66+.30*lit+.12*bounce;const bounds=face.reduce((b,p)=>[Math.min(b[0],p[0]),Math.min(b[1],p[1]),Math.max(b[2],p[0]),Math.max(b[3],p[1])],[Infinity,Infinity,-Infinity,-Infinity]);this.path(rim);c.fillStyle=rgb(color,factor*.57);c.fill();c.strokeStyle='rgba(255,255,255,.10)';c.lineWidth=.65;c.stroke();this.path(face);const grad=c.createLinearGradient(bounds[0],bounds[1],bounds[2]+.01,bounds[3]+.01);grad.addColorStop(0,rgb(color,factor,22));grad.addColorStop(.25,rgb(color,factor,8));grad.addColorStop(.7,rgb(color,factor));grad.addColorStop(1,rgb(color,factor*.82));c.fillStyle=grad;c.fill();c.strokeStyle='rgba(255,255,255,.27)';c.lineWidth=.7;c.stroke();
 const hover=this.hover&&this.hover.id===cubie.id&&V.dot(this.hover.normal,f.n)===1;if(hover&&!active){this.path(face);c.fillStyle='rgba(255,255,255,.13)';c.fill();c.strokeStyle='rgba(255,255,255,.8)';c.lineWidth=1.2;c.stroke();}
 if(!active)this.pickables.push({points:face,id:cubie.id,pos:cubie.p.slice(),normal:f.n.slice(),mid:world(V.mul(f.n,H+.01)),color:sticker.color});
 }}this.dirty=false;}
 pick(x,y){for(let i=this.pickables.length-1;i>=0;i--){const p=this.pickables[i];let hit=false;for(let a=0,b=p.points.length-1;a<p.points.length;b=a++){const A=p.points[a],B=p.points[b];if((A[1]>y)!==(B[1]>y)&&x<(B[0]-A[0])*(y-A[1])/(B[1]-A[1])+A[0])hit=!hit;}if(hit)return p;}return null;}
 swipe(p,dx,dy){const len=Math.hypot(dx,dy);if(len<12)return null;let best=null;for(let a=0;a<3;a++){if(Math.abs(p.normal[a])>.5)continue;const t=[0,0,0];t[a]=1;const a0=this.project(p.mid),a1=this.project(V.add(p.mid,V.mul(t,.42))),sx=a1[0]-a0[0],sy=a1[1]-a0[1],slen=Math.hypot(sx,sy);if(slen<1)continue;const score=(dx*sx+dy*sy)/(len*slen);if(!best||Math.abs(score)>Math.abs(best.score))best={t,score};}if(!best||Math.abs(best.score)<.45)return null;const ax=V.cross(p.normal,V.mul(best.t,Math.sign(best.score))),axis=ax.findIndex(v=>Math.abs(v)>.5);return notation(axis,p.pos[axis],Math.sign(ax[axis]));}
}
export {Cube,Renderer,FACES,FACE_IDS,NORMALS,PALETTES,V,parse,inverse,notation,simplify,scramble,quarter,rotate,clamp};
