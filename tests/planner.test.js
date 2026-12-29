// Run with: node --test tests/*.test.js
const test=require('node:test'),assert=require('node:assert');
const T=require('../static/planner.js');
const base={economy:8,tank:50,startFuel:50,reserve:8};
const st=(name,pos,price,off=0)=>({name,pos,price,off});

test('no stop when the tank covers the trip',()=>{
  const p=T.plan({...base,totalKm:400,stations:[st('a',200,1.8)]});
  assert.equal(p.ok,true);assert.equal(p.stops.length,0);assert.equal(p.endFuel,18);
});
test('buys just enough at a dear station to reach a cheap one',()=>{
  const p=T.plan({...base,totalKm:900,stations:[st('dear',300,2.2),st('cheap',600,1.8)]});
  assert.deepEqual(p.stops.map(s=>s.name),['dear','cheap']);
  assert.equal(p.stops[0].litres,6);
  assert.equal(p.stops[1].arrive,8);
});
test('fills up at the cheap station when dearer ones follow',()=>{
  const p=T.plan({...base,startFuel:10,totalKm:900,stations:[st('cheap',5,1.8),st('dear',400,2.2)]});
  assert.equal(p.stops[0].full,true);
});
test('skips a stop that saves less than it is worth',()=>{
  const p=T.plan({...base,startFuel:20,totalKm:400,stations:[st('a',10,1.90),st('b',100,1.89)]});
  assert.equal(p.stops.length,1);
});
test('a long detour outweighs a slightly lower price',()=>{
  const p=T.plan({...base,totalKm:800,stations:[st('far',400,1.88,15),st('near',400,1.90,0)]});
  assert.deepEqual(p.stops.map(s=>s.name),['near']);
});
test('reports the gap when no station is in range',()=>{
  const p=T.plan({...base,totalKm:1200,stations:[st('a',100,1.8),st('b',900,1.8)]});
  assert.equal(p.ok,false);assert.equal(p.gap.from,625);assert.equal(p.gap.to,900);
});
test('matches exhaustive search and always keeps the reserve',()=>{
  let seed=7;const rnd=()=>(seed=seed*16807%2147483647)/2147483647;
  for(let k=0;k<150;k++){
    const o={economy:10,tank:20,startFuel:12,reserve:3,totalKm:300,
      stations:Array.from({length:4},(_,i)=>st('s'+i,Math.round(rnd()*28)*10+10,1.7+rnd()*.6)).sort((a,b)=>a.pos-b.pos)};
    const p=T.plan(o);
    // exhaustive: at each station try every purchase in half litres
    const go=(i,pos,g)=>{
      const endG=g-Math.ceil((o.totalKm-pos)/5-1e-9);
      let b=endG>=6?0:Infinity;
      for(let j=i;j<4;j++){
        const s=o.stations[j],a=g-Math.ceil((s.pos-pos)/5-1e-9);
        if(a<6)break;
        for(let h=a+1;h<=40;h++)b=Math.min(b,(h-a)*.5*s.price+3+go(j+1,s.pos,h));
      }
      return b;
    };
    const want=k<25?go(0,0,24):null;
    if(want!==null){
      assert.equal(p.ok,want<Infinity);
      if(p.ok)assert.ok(Math.abs(p.cost+3*p.stops.length-want)<1e-6);
    }
    if(p.ok){
      let f=12,at=0;
      for(const s of p.stops){f-=(s.pos-at)*.1;assert.ok(f>=3-1e-9);f+=s.litres;assert.ok(f<=20+1e-9);at=s.pos;}
      assert.ok(f-(300-at)*.1>=3-1e-9);
    }
  }
});
test('stations are placed along the route and far ones dropped',()=>{
  const pts=[[-35,149],[-36,149],[-37,149]];
  const r=T.placeOnRoute([{name:'on',lat:-36,lon:149.01},{name:'off',lat:-36,lon:150}],pts,240,5);
  assert.equal(r.length,1);assert.ok(Math.abs(r[0].pos-120)<1);assert.ok(r[0].off<1);
});
test('road towns are visited in driving order both ways',()=>{
  const w=[-34.42,150.89],t=[-38.2,146.54],v=T.ROADS.hume.via;
  assert.deepEqual(T.orderVia(w,t,v),v);
  assert.deepEqual(T.orderVia(t,w,v),[...v].reverse());
});
test('reads both state feeds and typed prices',()=>{
  const nsw=T.parseNSW({stations:[{code:'1',name:'A',location:{latitude:-34,longitude:150}},{code:'2',name:'B',location:{}}],
    prices:[{stationcode:1,fueltype:'U91',price:187.9},{stationcode:1,fueltype:'E10',price:180},{stationcode:2,fueltype:'U91',price:170}]},'U91');
  assert.equal(nsw.length,1);assert.equal(nsw[0].price,1.879);
  const vic=T.parseVIC({fuelPriceDetails:[
    {fuelStation:{name:'V',location:{latitude:-38,longitude:147}},fuelPrices:[{fuelType:'U91',price:187.5,isAvailable:true}]},
    {fuelStation:{name:'Out',location:{latitude:-38,longitude:147}},fuelPrices:[{fuelType:'U91',price:150,isAvailable:false}]}]},'U91');
  assert.deepEqual(vic.map(s=>[s.name,s.price]),[['V',1.875]]);
  const o=T.parseOwn('APCO Bairnsdale, 187.5\nMogo $1.959\n7-Eleven Sale 190c\nrubbish');
  assert.deepEqual(o.good,[{name:'APCO Bairnsdale',price:1.875},{name:'Mogo',price:1.959},{name:'7-Eleven Sale',price:1.9}]);
  assert.deepEqual(o.bad,['rubbish']);
});
