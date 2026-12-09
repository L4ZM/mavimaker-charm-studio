/* Shared planar contours: every material boundary uses the same smoothed points.
   Original MaviMaker geometry; polygon triangulation uses ISC-licensed Earcut. */
function boundaryLoops(mask,w,h){
  const stride=w+1,edges=new Map();
  const has=(x,y)=>x>=0&&y>=0&&x<w&&y<h&&mask[y*w+x];
  const add=(a,b)=>{if(edges.has(a))throw Error('Contacto diagonal ambiguo; vuelve a procesar la imagen.');edges.set(a,b);};
  for(let y=0;y<h;y++)for(let x=0;x<w;x++)if(has(x,y)){
    const tl=y*stride+x,tr=tl+1,bl=tl+stride,br=bl+1;
    if(!has(x,y-1))add(tr,tl);
    if(!has(x+1,y))add(br,tr);
    if(!has(x,y+1))add(bl,br);
    if(!has(x-1,y))add(tl,bl);
  }
  const loops=[];
  while(edges.size){const start=edges.keys().next().value,loop=[];let v=start;
    do{loop.push(v);const next=edges.get(v);if(next===undefined)throw Error('Contorno abierto');edges.delete(v);v=next;}while(v!==start);
    if(loop.length>=4)loops.push(loop);
  }
  return loops;
}
function polygonArea(points){let a=0;for(let i=0,j=points.length-1;i<points.length;j=i++)a+=points[j][0]*points[i][1]-points[i][0]*points[j][1];return a/2;}
function insidePolygon(p,points){let inside=false;for(let i=0,j=points.length-1;i<points.length;j=i++){
  const a=points[i],b=points[j];if((a[1]>p[1])!==(b[1]>p[1])&&p[0]<(b[0]-a[0])*(p[1]-a[1])/(b[1]-a[1])+a[0])inside=!inside;
}return inside;}
function pruneStraight(points){
  // Earcut may discard exactly collinear vertices. Remove them from both caps
  // and walls first so exported edges remain conforming and watertight.
  let p=points;
  for(let pass=0;pass<3;pass++){
    const q=p.filter((b,i)=>{const a=p[(i+p.length-1)%p.length],c=p[(i+1)%p.length];return Math.abs((b[0]-a[0])*(c[1]-b[1])-(b[1]-a[1])*(c[0]-b[0]))>1e-10;});
    if(q.length===p.length||q.length<3)break;p=q;
  }
  return p;
}
function contourPlan(layers,w,h){
  let loops=layers.map(l=>boundaryLoops(l.mask,w,h)),edges=new Map();
  const adj=new Map(),original=new Map(),stride=w+1;
  const edgeKey=(a,b)=>a<b?a+','+b:b+','+a;
  for(const polygons of loops)for(const loop of polygons)for(let i=0;i<loop.length;i++){
    const a=loop[i],b=loop[(i+1)%loop.length],key=edgeKey(a,b);
    edges.set(key,[a,b]);
    for(const [u,v] of [[a,b],[b,a]]){if(!adj.has(u))adj.set(u,new Set());adj.get(u).add(v);original.set(u,[u%stride,-Math.floor(u/stride)]);}
  }
  // A one-pixel island or hole has four vertices. Limit its shared corners
  // to a quarter of a sample so smoothing cannot shrink it below the cap triangulation tolerance.
  const tinyCorners=new Set(loops.flatMap(polygons=>polygons.filter(loop=>loop.length===4).flat()));
  let points=new Map(original);
  // Smooth only along the contour graph. Junctions stay fixed and a movement
  // cap protects narrow strokes. Shared interfaces cannot drift apart.
  for(let pass=0;pass<16;pass++){
    const next=new Map(points);
    for(const [id,neighbors] of adj)if(neighbors.size===2){
      const [a,b]=[...neighbors].map(n=>points.get(n)),p=points.get(id),o=original.get(id);
      let q=[.5*p[0]+.25*(a[0]+b[0]),.5*p[1]+.25*(a[1]+b[1])];
      const dx=q[0]-o[0],dy=q[1]-o[1],d=Math.hypot(dx,dy),limit=Math.min(tinyCorners.has(id)?.25:1.25,.08*h/(+$('size').value||40));
      if(d>limit)q=[o[0]+dx*limit/d,o[1]+dy*limit/d];next.set(id,q);
    }
    points=next;
  }
  // Detect boundary intersections with a spatial grid and back off smoothing
  // when a very thin region would change topology.
  function crosses(map,segments=edges,affected){
    const bins=new Map(),cross=(a,b,c)=>(b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);
    for(const [a,b] of segments.values()){
      const p=map.get(a),q=map.get(b);
      for(let x=Math.floor(Math.min(p[0],q[0]));x<=Math.floor(Math.max(p[0],q[0]));x++)for(let y=Math.floor(Math.min(p[1],q[1]));y<=Math.floor(Math.max(p[1],q[1]));y++){
        const key=x+','+y,bin=bins.get(key)||[];
        for(const [c,d] of bin)if(a!==c&&a!==d&&b!==c&&b!==d){const r=map.get(c),s=map.get(d);
          if(cross(p,q,r)*cross(p,q,s)<-1e-12&&cross(r,s,p)*cross(r,s,q)<-1e-12){
            if(!affected)return true;
            for(const id of [a,b,c,d])affected.add(id);
          }
        }
        bin.push([a,b]);bins.set(key,bin);
      }
    }
    return false;
  }
  // Reduce movement only at intersecting segments. A tiny region should not
  // bring the rest of the design back to a pixel grid.
  let smoothingScale=1;
  for(let pass=0;pass<12;pass++){
    const affected=new Set();
    crosses(points,edges,affected);
    if(!affected.size)break;
    smoothingScale/=2;
    for(const id of affected){
      const p=points.get(id),o=original.get(id);
      points.set(id,pass>=8?o:[(p[0]+o[0])/2,(p[1]+o[1])/2]);
    }
  }
  if(crosses(points))points=new Map(original);
  // Simplify each shared boundary once, keeping junctions and small features.
  // Three independent passes bound the accumulated deviation to 0.036 mm.
  const modelSize=+$('size').value||40;
  for(let pass=0;pass<3;pass++){
    const removed=new Set(),shortcuts=new Set();
    const smallLoops=new Set(loops.flatMap(polygons=>polygons.filter(loop=>loop.length<=6).flat()));
    for(const [id,neighbors] of adj){
      if(neighbors.size!==2||smallLoops.has(id))continue;
      const [a,b]=neighbors;
      const shortcut=edgeKey(a,b);
      if(removed.has(a)||removed.has(b)||adj.get(a).has(b)||shortcuts.has(shortcut))continue;
      const p=points.get(a),q=points.get(id),r=points.get(b);
      const dx=r[0]-p[0],dy=r[1]-p[1],length=Math.hypot(dx,dy);
      const along=(q[0]-p[0])*dx+(q[1]-p[1])*dy;
      if(along<=0||along>=length*length)continue;
      if(Math.abs(dx*(q[1]-p[1])-dy*(q[0]-p[0]))>length*.012*h/modelSize)continue;
      removed.add(id);
      shortcuts.add(shortcut);
    }
    if(!removed.size)break;
    const nextEdges=new Map(edges);
    for(const id of removed){
      const [a,b]=adj.get(id);
      nextEdges.delete(edgeKey(a,id));
      nextEdges.delete(edgeKey(id,b));
      nextEdges.set(edgeKey(a,b),[a,b]);
    }
    if(crosses(points,nextEdges))break;
    for(const id of removed){
      const [a,b]=adj.get(id);
      adj.get(a).delete(id);adj.get(a).add(b);
      adj.get(b).delete(id);adj.get(b).add(a);
      adj.delete(id);
    }
    edges=nextEdges;
    loops=loops.map(polygons=>polygons.map(loop=>loop.filter(id=>!removed.has(id))));
  }

  // Fit cubic Bézier spans to the retained knots. Each material on either
  // side of a boundary reuses the same sampled points, in opposite order.
  const curveEdges=new Map(),samples=new Map();
  let nextId=(w+1)*(h+1);
  const tangent=(id,other)=>{
    const p=points.get(id),q=points.get(other);
    const chord=[q[0]-p[0],q[1]-p[1]];
    if(adj.get(id).size!==2||tinyCorners.has(id))return chord;
    const neighbor=[...adj.get(id)].find(n=>n!==other);
    const r=points.get(neighbor),incoming=[p[0]-r[0],p[1]-r[1]];
    const length=Math.hypot(...chord),inLength=Math.hypot(...incoming);
    const dot=incoming[0]*chord[0]+incoming[1]*chord[1];
    if(dot<.85*length*inLength)return chord;
    const direction=chord.map((v,i)=>v/length+incoming[i]/inLength);
    const scale=Math.min(length,inLength)/Math.hypot(...direction);
    return direction.map(v=>v*scale);
  };
  const tolerance=.015*h/modelSize;
  for(const [key,[a,b]] of edges){
    const p=points.get(a),q=points.get(b),u=tangent(a,b),v=tangent(b,a);
    const dx=q[0]-p[0],dy=q[1]-p[1],length=Math.hypot(dx,dy);
    const deviation=Math.max(Math.abs(dx*u[1]-dy*u[0]),Math.abs(dx*v[1]-dy*v[0]))/(3*length);
    const steps=deviation>tolerance/8
      ?Math.min(16,Math.ceil(Math.max(length/(.085*h/modelSize),Math.sqrt(deviation/tolerance))))
      :1;
    const ids=[a];
    for(let i=1;i<steps;i++){
      const t=i/steps,s=1-t,id=nextId++;
      points.set(id,p.map((value,j)=>s*s*(1+2*t)*value+t*t*(3-2*t)*q[j]+s*s*t*u[j]+s*t*t*v[j]));
      ids.push(id);
    }
    ids.push(b);
    samples.set(key,ids);
    for(let i=1;i<ids.length;i++)curveEdges.set(edgeKey(ids[i-1],ids[i]),[ids[i-1],ids[i]]);
  }
  if(!crosses(points,curveEdges)){
    loops=loops.map(polygons=>polygons.map(loop=>loop.flatMap((a,i)=>{
      const b=loop[(i+1)%loop.length],ids=samples.get(edgeKey(a,b));
      return ids[0]===a?ids.slice(0,-1):ids.slice(1).reverse();
    })));
  }
  const basePoints=loops[0].flat().map(id=>points.get(id));
  let minX=Infinity,maxX=-Infinity,minY=Infinity,maxY=-Infinity;
  for(const p of basePoints){minX=Math.min(minX,p[0]);maxX=Math.max(maxX,p[0]);minY=Math.min(minY,p[1]);maxY=Math.max(maxY,p[1]);}
  return {loops,points,minX,maxX,minY,maxY,smoothingScale};
}
let contourCache=null;
function getContourPlan(){
  if(!contourCache||contourCache.layers!==state.layers||contourCache.w!==state.w||contourCache.h!==state.h||contourCache.size!==+$('size').value){contourCache={layers:state.layers,w:state.w,h:state.h,size:+$('size').value,plan:contourPlan(state.layers,state.w,state.h)};}
  return contourCache.plan;
}
drawPreviewOnly=function(){
  const preview=$('preview');
  if(!state.layers.length){preview.replaceChildren();return;}
  const plan=getContourPlan();
  const scale=Math.min(370/(plan.maxX-plan.minX),370/(plan.maxY-plan.minY));
  const cx=(plan.minX+plan.maxX)/2,cy=(plan.minY+plan.maxY)/2;
  const paths=state.layers.map((layer,index)=>{
    const path=document.createElementNS('http://www.w3.org/2000/svg','path');
    const segments=plan.loops[index].map(loop=>loop.map((id,i)=>{
      const [x,y]=plan.points.get(id);
      return (i?'L':'M')+(200+(x-cx)*scale).toFixed(4)+' '+(200-(y-cy)*scale).toFixed(4);
    }).join('')+'Z');
    path.setAttribute('d',segments.join(''));
    path.setAttribute('fill',layer.color);
    path.setAttribute('fill-rule','evenodd');
    return path;
  });
  preview.replaceChildren(...paths);
};
triangles=function(layer,index){
  const size=+$('size').value;
  if(!Number.isFinite(size)||size<=0||!Number.isFinite(layer.height)||layer.height<=0)throw Error('Medidas inválidas');
  const plan=getContourPlan(),scale=size/(plan.maxY-plan.minY),cx=(plan.minX+plan.maxX)/2,cy=(plan.minY+plan.maxY)/2;
  const polygons=plan.loops[index].map(loop=>pruneStraight(loop.map(id=>{const p=plan.points.get(id);return[+((p[0]-cx)*scale).toFixed(7),+((p[1]-cy)*scale).toFixed(7)];})));
  const outers=polygons.filter(p=>polygonArea(p)>0).map(p=>({points:p,holes:[]}));
  for(const hole of polygons.filter(p=>polygonArea(p)<0)){
    const parents=outers.filter(p=>insidePolygon(hole[0],p.points)).sort((a,b)=>polygonArea(a.points)-polygonArea(b.points));
    if(!parents.length)throw Error('Hueco sin contorno exterior');parents[0].holes.push(hole);
  }
  const z0=index?state.layers[0].height:0,z1=z0+layer.height,out=[];
  const tri=(a,b,c)=>out.push(a,b,c);
  for(const outer of outers){
    const rings=[outer.points,...outer.holes],flat=[],holes=[];let count=0;
    rings.forEach((r,i)=>{if(i)holes.push(count);for(const p of r){flat.push(...p);count++;}});
    const all=rings.flat(),raw=CharmEarcut(flat,holes,2),caps=[],repair=new Set();
    const cross=(a,b,c)=>(b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);
    for(let k=0;k<raw.length;k+=3){const f=raw.slice(k,k+3);if(Math.abs(cross(...f.map(i=>all[i])))<1e-10)f.forEach(i=>repair.add(i));else caps.push(f);}
    // Earcut can emit a zero-area ear on a straight diagonal. Remove that ear
    // and split the neighboring cap at its boundary vertex to keep walls sewn.
    for(const id of repair){const p=all[id];for(let k=0;k<caps.length;k++){
      const f=caps[k];if(f.includes(id))continue;
      for(let j=0;j<3;j++){const a=all[f[j]],b=all[f[(j+1)%3]];
        if(Math.abs(cross(a,b,p))<1e-10&&(p[0]-a[0])*(p[0]-b[0])+(p[1]-a[1])*(p[1]-b[1])<-1e-12){
          const c=f[(j+2)%3];caps[k]=[f[j],id,c];caps.push([id,f[(j+1)%3],c]);break;
        }
      }
    }}
    const indices=caps.flat();
    for(let i=0;i<indices.length;i+=3){let [a,b,c]=indices.slice(i,i+3).map(j=>all[j]);
      if((b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0])<0)[b,c]=[c,b];
      tri([...a,z1],[...b,z1],[...c,z1]);tri([...c,z0],[...b,z0],[...a,z0]);
    }
    for(const ring of rings)for(let i=0;i<ring.length;i++){
      const a=ring[i],b=ring[(i+1)%ring.length];
      tri([...a,z0],[...b,z0],[...b,z1]);tri([...a,z0],[...b,z1],[...a,z1]);
    }
  }
  return out;
};
