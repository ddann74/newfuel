// Multi-stop fuel planning for long trips. Everything in here is plain
// calculation - no network, no page access - so it can be tested with
// `node --test tests/`. app.js does the fetching and drawing.
const TripPlanner=(()=>{
  // Towns that pin the route to a particular road. Coordinates are in-town
  // points, so no geocoding is needed. Listed north to south; orderVia()
  // flips them for a northbound drive.
  const ROADS={
    fastest:{label:'Fastest',via:[]},
    hume:{label:'Hume Highway',via:[[-36.0737,146.9135],[-37.0265,145.1392]]},       // Albury, Seymour
    coast:{label:'Princes Highway (coast)',via:[[-35.7082,150.1743],[-37.0631,149.9040]]} // Batemans Bay, Eden
  };

  // The app's fuel names -> the codes each state's price feed uses.
  const FUEL_CODES={
    E10:{nsw:['E10'],vic:['E10']}, U91:{nsw:['U91'],vic:['U91']},
    U95:{nsw:['P95'],vic:['P95']}, U98:{nsw:['P98'],vic:['P98']},
    P98:{nsw:['P98'],vic:['P98']}, Diesel:{nsw:['DL','PDL'],vic:['DSL','PDSL']}
  };

  function km(a,b){
    const r=Math.PI/180,dLat=(b[0]-a[0])*r,dLon=(b[1]-a[1])*r;
    const h=Math.sin(dLat/2)**2+Math.cos(a[0]*r)*Math.cos(b[0]*r)*Math.sin(dLon/2)**2;
    return 12742*Math.asin(Math.sqrt(h));
  }

  function orderVia(from,to,via){
    if(via.length<2)return via;
    const len=v=>[from,...v,to].reduce((t,p,i,a)=>i?t+km(a[i-1],p):0,0);
    const back=[...via].reverse();
    return len(back)<len(via)?back:via;
  }

  // Place each station on the route: `pos` = km from the start, `off` = km
  // away from the road. Stations further than maxOff are dropped.
  // roadKm is the routed distance; the drawn line is always slightly shorter,
  // so positions are scaled up to match it.
  function placeOnRoute(stations,points,roadKm,maxOff){
    const cum=[0];
    for(let i=1;i<points.length;i++)cum.push(cum[i-1]+km(points[i-1],points[i]));
    const scale=roadKm/(cum[cum.length-1]||1);
    const pad=maxOff/85; // degrees; generous for longitude at these latitudes
    const lats=points.map(p=>p[0]),lons=points.map(p=>p[1]);
    const min=a=>a.reduce((m,v)=>v<m?v:m,Infinity),max=a=>a.reduce((m,v)=>v>m?v:m,-Infinity);
    const box=[min(lats)-pad,max(lats)+pad,min(lons)-pad,max(lons)+pad];
    const out=[];
    for(const s of stations){
      if(s.lat<box[0]||s.lat>box[1]||s.lon<box[2]||s.lon>box[3])continue;
      const kx=Math.cos(s.lat*Math.PI/180);
      let best=Infinity,pos=0;
      for(let i=1;i<points.length;i++){
        const a=points[i-1],b=points[i];
        if(Math.min(a[0],b[0])-pad>s.lat||Math.max(a[0],b[0])+pad<s.lat||
           Math.min(a[1],b[1])-pad>s.lon||Math.max(a[1],b[1])+pad<s.lon)continue;
        const dx=(b[1]-a[1])*kx,dy=b[0]-a[0],l=dx*dx+dy*dy;
        const t=l?Math.max(0,Math.min(1,((s.lon-a[1])*kx*dx+(s.lat-a[0])*dy)/l)):0;
        const d=km([s.lat,s.lon],[a[0]+t*dy,a[1]+t*(b[1]-a[1])]);
        if(d<best){best=d;pos=cum[i-1]+t*(cum[i]-cum[i-1]);}
      }
      if(best<=maxOff)out.push({...s,pos:pos*scale,off:best});
    }
    return out.sort((a,b)=>a.pos-b.pos);
  }

  // Keep the few cheapest stations in each stretch of road, so planning stays
  // quick through cities. Prices the driver typed in are always kept.
  function thin(stations,binKm=15,keep=3){
    const bins=new Map();
    for(const s of stations){
      const k=Math.floor(s.pos/binKm);
      if(!bins.has(k))bins.set(k,[]);
      bins.get(k).push(s);
    }
    return [...bins.values()]
      .flatMap(b=>b.sort((x,y)=>(y.own?1:0)-(x.own?1:0)||(x.price+x.off*.01)-(y.price+y.off*.01))
        .filter((s,i)=>i<keep||s.own))
      .sort((a,b)=>a.pos-b.pos);
  }

  const DETOUR=1.3;     // road distance is longer than straight-line distance
  const STEP=0.5;       // litres; fuel is tracked in half litres
  const STOP_COST=3;    // $ a stop must save to be worth making

  // Cheapest set of fill-ups that never drops below the reserve.
  // o: {stations, totalKm, economy (L/100km), tank, startFuel, reserve}
  // -> {ok:true, stops, cost, litres, endFuel} or {ok:false, gap:{from,to}}; `to` is null if no station lies ahead
  function plan(o){
    const lkm=o.economy/100,F=Math.floor(o.tank/STEP),R=Math.ceil(o.reserve/STEP);
    const S=[...o.stations].sort((a,b)=>a.pos-b.pos),n=S.length;
    const start={pos:0,off:0},end={pos:o.totalKm,off:0};
    // Rounded up, so rounding can only ever make the plan safer.
    const need=(a,b)=>Math.ceil((b.pos-a.pos+(a.off+b.off)*DETOUR)*lkm/STEP-1e-9);
    const s0=Math.min(F,Math.floor(o.startFuel/STEP));
    // arr[i][g]: cheapest way to pull in at station i holding g half-litres
    const arr=S.map(()=>new Float64Array(F+1).fill(Infinity)),from=S.map(()=>new Array(F+1));
    S.forEach((s,i)=>{const g=s0-need(start,s);if(g>=R)arr[i][g]=0;});

    let best=null;
    const direct=s0-need(start,end);
    if(direct>=R)best={cost:0,end:direct,last:null};
    let reach=Math.max(0,(s0-R)*STEP/lkm);

    for(let i=0;i<n;i++){
      // dep[h]: cheapest way to leave station i holding h half-litres
      const p=S[i].price*STEP,dep=new Float64Array(F+1).fill(Infinity),got=new Int32Array(F+1).fill(-1);
      let m=Infinity,mg=-1;
      for(let h=0;h<=F;h++){
        // best arrival strictly below h, so a stop always buys something
        if(mg>=0){dep[h]=m+h*p+STOP_COST;got[h]=mg;}
        const c=arr[i][h]-h*p;
        if(c<m){m=c;mg=h;}
      }
      if(mg<0)continue;
      reach=Math.max(reach,S[i].pos+(F-R)*STEP/lkm-S[i].off*DETOUR);
      const relax=(node,put)=>{
        const u=need(S[i],node);
        for(let h=u+R;h<=F;h++)if(got[h]>=0)put(h-u,dep[h],{i,h,g:got[h]});
      };
      for(let j=i+1;j<n;j++){
        if((S[j].pos-S[i].pos)*lkm>(F-R)*STEP)break;
        relax(S[j],(g,c,b)=>{if(c<arr[j][g]){arr[j][g]=c;from[j][g]=b;}});
      }
      relax(end,(g,c,b)=>{if(!best||c<best.cost-1e-9)best={cost:c,end:g,last:b};});
    }

    if(!best){
      const next=S.find(s=>s.pos>reach);
      return{ok:false,gap:{from:reach,to:next?next.pos:null}};
    }
    const stops=[];
    for(let b=best.last;b;b=from[b.i][b.g]){
      const s=S[b.i],litres=(b.h-b.g)*STEP;
      stops.unshift({...s,arrive:b.g*STEP,litres,leave:b.h*STEP,full:b.h===F,cost:litres*s.price});
    }
    const sum=k=>stops.reduce((t,s)=>t+s[k],0);
    return{ok:true,stops,cost:sum('cost'),litres:sum('litres'),endFuel:best.end*STEP};
  }

  // NSW FuelCheck "all prices" feed -> stations for one fuel, $ per litre.
  function parseNSW(raw,fuel){
    const codes=FUEL_CODES[fuel].nsw,price={};
    for(const p of raw.prices||[]){
      const v=parseFloat(p.price);
      if(codes.includes(p.fueltype)&&v>0&&!(price[p.stationcode]<=v))price[p.stationcode]=v;
    }
    return(raw.stations||[])
      .filter(s=>price[s.code]&&s.location?.latitude!=null&&s.location?.longitude!=null)
      .map(s=>({name:s.name||'Unknown',address:s.address||'',price:price[s.code]/100,
        lat:+s.location.latitude,lon:+s.location.longitude,source:'NSW FuelCheck'}));
  }

  // Service Victoria Servo Saver feed -> the same shape. About a day behind.
  function parseVIC(raw,fuel){
    const codes=FUEL_CODES[fuel].vic,out=[];
    for(const d of raw.fuelPriceDetails||[]){
      const s=d.fuelStation||{},at=s.location||{};
      const ps=(d.fuelPrices||[]).filter(p=>codes.includes(p.fuelType)&&p.isAvailable!==false&&p.price>0);
      if(!ps.length||at.latitude==null||at.longitude==null)continue;
      out.push({name:s.name||'Unknown',address:s.address||'',price:Math.min(...ps.map(p=>p.price))/100,
        lat:at.latitude,lon:at.longitude,source:"Servo Saver, yesterday's price"});
    }
    return out;
  }

  // "APCO Bairnsdale, 187.5" per line -> [{name, price}]. Bad lines go in `bad`.
  function parseOwn(text){
    const good=[],bad=[];
    for(const line of text.split('\n').map(l=>l.trim()).filter(Boolean)){
      const m=line.match(/^(.+?)[,\s]+\$?(\d+(?:\.\d+)?)\s*c?$/i);
      let price=m?+m[2]:0;
      if(price>10)price/=100;
      if(m&&price>=0.5&&price<=5)good.push({name:m[1].trim(),price});
      else bad.push(line);
    }
    return{good,bad};
  }

  return{ROADS,FUEL_CODES,km,orderVia,placeOnRoute,thin,plan,parseNSW,parseVIC,parseOwn};
})();
if(typeof module!=='undefined')module.exports=TripPlanner;
