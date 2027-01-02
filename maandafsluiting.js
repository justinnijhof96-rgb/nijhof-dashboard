/* Kwartaal afsluiten: totalen, controlelijst en het dossier voor de boekhouder (Excel, PDF's, originele stukken in één ZIP).
   Hoort bij financieel.html (#afsluiten). Rekent niets zelf uit wat de database al weet: bedragen komen uit fin_maand.
   Gebruikt JSZip en jsPDF; die worden pas geladen als er een dossier gebouwd wordt. */
(function(){
'use strict';
const MAANDEN=['januari','februari','maart','april','mei','juni','juli','augustus','september','oktober','november','december'];
const BEDRIJF={naam:'Nijhof Brothers Furniture',adres:'Dovenetel 9, 7322 DM Apeldoorn',btw:'NL868569215B01',kvk:'98613782'};
const START='2027-01-01';
const r2=x=>Math.round((Number(x)+Number.EPSILON)*100)/100;
const num=x=>{const n=Number(x);return isNaN(n)?0:n;};
const nf2=new Intl.NumberFormat('nl-NL',{minimumFractionDigits:2,maximumFractionDigits:2});
const eur=v=>{const n=Number(v);return v==null||isNaN(n)?'–':(n<0?'-':'')+'€ '+nf2.format(Math.abs(n));};
const datum=iso=>{if(!iso)return '';const p=String(iso).slice(0,10).split('-');return p.length===3?p[2]+'-'+p[1]+'-'+p[0]:String(iso);};
/* De periode is een kwartaal; 'maand' in de gegevens is de eerste dag ervan. */
const kwartaalNr=iso=>Math.floor((Number(String(iso).slice(5,7))-1)/3)+1;
const maandNaam=iso=>'kwartaal '+kwartaalNr(iso)+' '+String(iso).slice(0,4);
const code=iso=>String(iso).slice(0,4)+'-K'+kwartaalNr(iso);
const laatsteDag=iso=>{const p=String(iso).slice(0,10).split('-').map(Number);return new Date(Date.UTC(p[0],p[1]+2,0)).toISOString().slice(0,10);};
const volgendeMaand=iso=>{const p=String(iso).slice(0,10).split('-').map(Number);return new Date(Date.UTC(p[0],p[1]+2,1)).toISOString().slice(0,10);};
const isMarge=v=>v.lijn==='tweedehands';
const echt=v=>v.soort==='verkoop';

/* ---------- totalen ---------- */
function totalen(d){
  const V=d.verkopen||[],K=d.kosten||[],I=d.inkopen||[],B=(d.bank&&d.bank.regels)||[],E=d.extra||[];
  const som=(l,f)=>r2(l.reduce((s,x)=>s+num(f(x)),0));
  const th=V.filter(v=>isMarge(v)&&echt(v)),afb=V.filter(v=>v.soort==='afboeking'),nw=V.filter(v=>!isMarge(v)&&echt(v)),terug=V.filter(v=>v.soort==='terugbetaling');
  const zonder=K.filter(k=>num(k.btw21)===0&&num(k.btw9)===0);
  return {
    th:{n:th.length,omzet:som(th,v=>v.omzet),inkoop:som(th,v=>v.inkoop),marge:som(th,v=>num(v.omzet)-num(v.inkoop)),btw:som(th,v=>v.btw),winst:som(th,v=>v.winst)},
    afb:{n:afb.length,inkoop:som(afb,v=>v.inkoop)},
    nw:{n:nw.length,omzet:som(nw,v=>v.omzet),btw:som(nw,v=>v.btw),excl:som(nw,v=>num(v.omzet)-num(v.btw)),inkoop:som(nw,v=>v.inkoop),winst:som(nw,v=>v.winst)},
    terug:{n:terug.length,bedrag:som(terug,v=>v.omzet),btw:som(terug,v=>v.btw)},
    kosten:{n:K.length,bonnen:K.filter(k=>k.soort==='bon').length,facturen:K.filter(k=>k.soort==='factuur').length,bedrag:som(K,k=>k.bedrag),btw21:som(K,k=>k.btw21),btw9:som(K,k=>k.btw9),zonder:som(zonder,k=>k.bedrag)},
    inkopen:{n:I.length,bedrag:som(I,i=>i.prijs)},
    extra:{n:E.length,bedrag:som(E,e=>e.bedrag)},
    bank:{n:B.length,open:B.filter(b=>b.status==='open'||b.status==='voorstel').length,bij:som(B.filter(b=>num(b.bedrag)>0),b=>b.bedrag),af:som(B.filter(b=>num(b.bedrag)<0),b=>b.bedrag)}
  };
}

/* ---------- controlelijst: wat ontbreekt er of vraagt aandacht ---------- */
function controle(d,ctx){
  const uit=[],V=d.verkopen||[],K=d.kosten||[],I=d.inkopen||[],bank=d.bank||{},B=bank.regels||[],A=bank.afschriften||[];
  const maand=String(d.maand).slice(0,10),eind=laatsteDag(maand),vandaag=ctx&&ctx.vandaag?String(ctx.vandaag).slice(0,10):'';
  const voeg=(code,ernst,titel,uitleg,regels)=>{if(regels===true||(regels&&regels.length))uit.push({code:code,ernst:ernst,titel:titel,uitleg:uitleg,regels:regels===true?[]:regels});};
  const rv=v=>({t:[v.factuur,v.product].filter(Boolean).join(' · ')||'Verkoop',d:v.d,b:v.omzet});
  if(vandaag&&vandaag<=eind)voeg('maand_loopt','letop','Het kwartaal is nog niet afgelopen','Er kunnen nog verkopen, bonnen en bankregels bijkomen. Vaststellen kan vanaf '+datum(volgendeMaand(maand))+'.',true);
  if(maand<START)voeg('voor_start','letop','Dit kwartaal ligt voor de start op 1 januari 2027','De gegevens van voor de start zijn niet volledig. Gebruik dit kwartaal om te oefenen of als losse aanvulling.',true);
  voeg('verkoop_zonder_factuur','mist','Verkoop zonder factuur','Van deze verkopen is geen factuur als PDF gevonden. Maak de factuur opnieuw aan in de verkoop-app.',
    V.filter(v=>echt(v)&&v.bron==='verkoop-app'&&!v.fpdf).map(rv));
  voeg('webshop_zonder_factuur','mist','Webshopbestelling zonder factuur','Voor deze bestellingen is nog geen factuur gemaakt in Growth OS.',
    V.filter(v=>echt(v)&&v.bron==='webshop'&&!(v.gf&&v.gf.length)).map(rv));
  voeg('verkoop_zonder_inkoop','mist','Tweedehands verkocht zonder inkoopprijs','Zonder inkoopprijs wordt er btw over de hele verkoopprijs gerekend. Vul de inkoopprijs in bij het meubel.',
    V.filter(v=>echt(v)&&isMarge(v)&&num(v.inkoop)===0).map(rv));
  voeg('kostprijs_ontbreekt','mist','Nieuw verkocht zonder kostprijs','De winst van deze verkopen is te hoog tot de kostprijs is ingevuld in Growth OS.',
    V.filter(v=>echt(v)&&!isMarge(v)&&num(v.inkoop)===0).map(rv));
  voeg('verkocht_zonder_bewijs','mist','Verkocht meubel zonder inkoopbewijs','Voor de margeregeling hoort bij elk verkocht meubel een bewijs van de inkoop. Voeg de foto toe via Voorraad in de verkoop-app.',
    V.filter(v=>echt(v)&&isMarge(v)&&v.item&&!v.item.b1&&!v.item.b2).map(rv));
  voeg('inkoop_zonder_bewijs','mist','Ingekocht meubel zonder bewijsfoto','Van deze inkopen is geen foto van het inkoopbewijs opgeslagen.',
    I.filter(i=>!i.b1&&!i.b2&&i.status!=='verwijderd').map(i=>({t:[i.bon,i.naam].filter(Boolean).join(' · '),d:i.d,b:i.prijs})));
  voeg('inkoop_nul','letop','Ingekocht meubel zonder prijs','Klopt het dat deze meubels gratis zijn opgehaald? Anders de inkoopprijs invullen.',
    I.filter(i=>num(i.prijs)===0&&i.status!=='verwijderd').map(i=>({t:[i.bon,i.naam].filter(Boolean).join(' · '),d:i.d,b:0})));
  voeg('bon_zonder_stuk','mist','Kosten zonder bon of factuur','Bij deze kosten is geen foto of PDF opgeslagen.',
    K.filter(k=>!k.pdf&&!k.foto).map(k=>({t:[k.winkel,k.oms].filter(Boolean).join(' · ')||'Kosten',d:k.d,b:k.bedrag})));
  voeg('bon_zonder_bedrag','mist','Bon of factuur zonder bedrag','Het bedrag kon niet worden uitgelezen. Vul het in of laat de boekhouder het van het stuk overnemen.',
    K.filter(k=>k.bedrag==null).map(k=>({t:[k.winkel,k.oms].filter(Boolean).join(' · ')||'Kosten',d:k.d,b:null})));
  voeg('factuur_zonder_btw','letop','Factuur zonder btw','Op deze facturen staat geen btw. Komt de factuur uit het buitenland, dan moet de btw mogelijk verlegd worden. Laat de boekhouder dit beoordelen.',
    K.filter(k=>k.soort==='factuur'&&num(k.bedrag)>0&&num(k.btw21)===0&&num(k.btw9)===0).map(k=>({t:[k.winkel,k.nr?'nr. '+k.nr:''].filter(Boolean).join(' · ')||'Factuur',d:k.d,b:k.bedrag})));
  if(!B.length&&!A.length)voeg('bank_geen','mist','Geen bankbestand voor dit kwartaal','Upload het bankbestand van dit kwartaal onder Boekhouding. Dan ziet de boekhouder welke betaling bij welk stuk hoort.',true);
  else{
    const tot=A.reduce((m,a)=>a.tot&&String(a.tot)>m?String(a.tot).slice(0,10):m,'');
    if(tot&&tot<eind&&(!vandaag||vandaag>eind))voeg('bank_onvolledig','mist','Bankbestand loopt niet tot het einde van het kwartaal','De bankregels lopen tot en met '+datum(tot)+'. Upload een bestand dat het hele kwartaal dekt.',true);
    voeg('bank_open','letop','Bankregels zonder stuk','Deze regels staan onder Boekhouding nog op Nog doen.',
      B.filter(b=>b.status==='open'||b.status==='voorstel').map(b=>({t:[b.naam,b.oms].filter(Boolean).join(' · ')||'Bankregel',d:b.d,b:b.bedrag})));
  }
  voeg('open_bedrag','letop','Verkoop nog niet helemaal betaald','Deze klanten hebben nog een bedrag openstaan. De verkoop telt al helemaal mee in dit kwartaal.',
    V.filter(v=>echt(v)&&num(v.open)>0).map(v=>({t:[v.factuur,v.klant||v.product].filter(Boolean).join(' · '),d:v.d,b:v.open})));
  return uit;
}

/* ---------- bestandsnamen in het dossier ---------- */
function veilig(s,max){
  return String(s==null?'':s).normalize('NFKD').replace(/[\u0300-\u036f]/g,'').replace(/[\\/:*?"<>|\u0000-\u001f]/g,' ').replace(/\s+/g,' ').trim().replace(/[. ]+$/,'').slice(0,max||70).trim();
}
const MAP={kosten:'1 Kostenbonnen en facturen',inkoop:'2 Inkoopbonnen meubels',verkoop:'3 Verkoopfacturen',marge:'4 Margebladen',contract:'5 Contracten'};
function plan(d){
  const gebruikt={};
  const uniek=pad=>{let p=pad,i=2;const punt=pad.lastIndexOf('.'),basis=pad.slice(0,punt),ext=pad.slice(punt);while(gebruikt[p.toLowerCase()]){p=basis+' ('+i+')'+ext;i++;}gebruikt[p.toLowerCase()]=1;return p;};
  const P={kosten:{},inkoop:{},verkoop:{},marge:{},facturen:[],contract:{},contracten:[]};
  for(const k of d.kosten||[]){
    if(!k.pdf&&!k.foto)continue;
    P.kosten[k.soort+':'+k.id]=uniek(MAP.kosten+'/'+veilig([String(k.d).slice(0,10),k.winkel||k.oms||(k.soort==='bon'?'Bon':'Factuur'),k.nr].filter(Boolean).join(' '))+'.pdf');
  }
  for(const i of d.inkopen||[])P.inkoop[i.id]=uniek(MAP.inkoop+'/'+veilig(['Inkoopbon',i.bon,i.naam].filter(Boolean).join(' '))+'.pdf');
  const gezien={};
  for(const v of d.verkopen||[]){
    const lijst=[];
    if(v.fpdf)lijst.push({bucket:'facturen-pdf',pad:v.fpdf,nr:v.factuur});
    for(const g of v.gf||[])if(g.pdf)lijst.push({bucket:'growth-facturen',pad:g.pdf,nr:g.nr});
    const namen=[];
    for(const f of lijst){
      const sleutel=f.bucket+'/'+f.pad;
      if(!gezien[sleutel]){gezien[sleutel]=uniek(MAP.verkoop+'/'+veilig(f.nr||f.pad.split('/').pop().replace(/\.pdf$/i,''))+'.pdf');P.facturen.push({bucket:f.bucket,pad:f.pad,naam:gezien[sleutel]});}
      namen.push(gezien[sleutel]);
    }
    P.verkoop[v.id]=namen;
    const cn=[];
    for(const c of v.ct||[]){
      if(!c.pdf)continue;
      const sleutel='contracten-pdf/'+c.pdf;
      if(!gezien[sleutel]){gezien[sleutel]=uniek(MAP.contract+'/'+veilig(['Contract',c.nr||c.pdf.split('/').pop().replace(/\.pdf$/i,''),v.klant].filter(Boolean).join(' '))+'.pdf');P.contracten.push({bucket:'contracten-pdf',pad:c.pdf,naam:gezien[sleutel]});}
      cn.push(gezien[sleutel]);
    }
    P.contract[v.id]=cn;
    if(isMarge(v)&&v.soort!=='terugbetaling')P.marge[v.id]=uniek(MAP.marge+'/'+veilig(['Marge',v.factuur,v.product].filter(Boolean).join(' '))+'.pdf');
  }
  return P;
}

/* ---------- Excel (xlsx) zonder extra bibliotheek: alleen wat dit dossier nodig heeft ---------- */
const xesc=s=>String(s).replace(/[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD]/g,'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
const kolLetter=i=>{let s='';i++;while(i>0){const m=(i-1)%26;s=String.fromCharCode(65+m)+s;i=Math.floor((i-1)/26);}return s;};
const S={kop:1,euro:2,datum:3,euroVet:4,vet:5,titel:6,tekst:7};
const cE=v=>(v==null||v===''||isNaN(Number(v)))?null:{v:r2(v),s:S.euro};
const cD=iso=>{if(!iso)return null;const p=String(iso).slice(0,10).split('-').map(Number);if(p.length!==3||p.some(isNaN))return String(iso);return {v:Math.round((Date.UTC(p[0],p[1]-1,p[2])-Date.UTC(1899,11,30))/86400000),s:S.datum};};
const cK=t=>({v:t,s:S.kop});
const cV=t=>({v:t,s:S.vet});
function bladXml(blad){
  let x='<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"'+(blad.eerste?' tabSelected="1"':'')+'>';
  if(blad.vries)x+='<pane ySplit="'+blad.vries+'" topLeftCell="A'+(blad.vries+1)+'" activePane="bottomLeft" state="frozen"/>';
  x+='</sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/><cols>';
  blad.breedtes.forEach((w,i)=>{x+='<col min="'+(i+1)+'" max="'+(i+1)+'" width="'+w+'" customWidth="1"/>';});
  x+='</cols><sheetData>';
  blad.rijen.forEach((rij,ri)=>{
    x+='<row r="'+(ri+1)+'"'+(blad.kopRij===ri?' ht="32" customHeight="1"':'')+'>';
    (rij||[]).forEach((c,ci)=>{
      if(c==null||c==='')return;
      const ref=kolLetter(ci)+(ri+1),o=(typeof c==='object')?c:{v:c},st=o.s?' s="'+o.s+'"':'';
      if(o.f)x+='<c r="'+ref+'"'+st+'><f>'+xesc(o.f)+'</f><v>'+(Number(o.v)||0)+'</v></c>';
      else if(typeof o.v==='number')x+='<c r="'+ref+'"'+st+'><v>'+o.v+'</v></c>';
      else x+='<c r="'+ref+'"'+st+' t="inlineStr"><is><t xml:space="preserve">'+xesc(o.v)+'</t></is></c>';
    });
    x+='</row>';
  });
  x+='</sheetData>';
  if(blad.filter)x+='<autoFilter ref="'+blad.filter+'"/>';
  x+='<pageMargins left="0.5" right="0.5" top="0.6" bottom="0.6" header="0.3" footer="0.3"/><pageSetup paperSize="9" orientation="landscape" fitToHeight="0"/></worksheet>';
  return x;
}
async function maakXlsx(JSZip,bladen){
  const z=new JSZip();
  z.file('[Content_Types].xml','<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'+bladen.map((b,i)=>'<Override PartName="/xl/worksheets/sheet'+(i+1)+'.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>').join('')+'</Types>');
  z.file('_rels/.rels','<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>');
  z.file('xl/workbook.xml','<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>'+bladen.map((b,i)=>'<sheet name="'+xesc(b.naam.replace(/[\\/?*\[\]:]/g,' ').slice(0,31))+'" sheetId="'+(i+1)+'" r:id="rId'+(i+1)+'"/>').join('')+'</sheets></workbook>');
  z.file('xl/_rels/workbook.xml.rels','<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'+bladen.map((b,i)=>'<Relationship Id="rId'+(i+1)+'" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet'+(i+1)+'.xml"/>').join('')+'<Relationship Id="rId'+(bladen.length+1)+'" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>');
  z.file('xl/styles.xml','<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'+
    '<numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0.00"/></numFmts>'+
    '<fonts count="3"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="15"/><name val="Calibri"/></font></fonts>'+
    '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFFE8D6"/><bgColor indexed="64"/></patternFill></fill></fills>'+
    '<borders count="3"><border><left/><right/><top/><bottom/><diagonal/></border><border><left/><right/><top/><bottom style="thin"><color rgb="FFE87722"/></bottom><diagonal/></border><border><left/><right/><top style="thin"><color rgb="FF64748B"/></top><bottom/><diagonal/></border></borders>'+
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'+
    '<cellXfs count="8">'+
      '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'+
      '<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>'+
      '<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>'+
      '<xf numFmtId="14" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment horizontal="left"/></xf>'+
      '<xf numFmtId="164" fontId="1" fillId="0" borderId="2" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1"/>'+
      '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>'+
      '<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/>'+
      '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>'+
    '</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>');
  bladen.forEach((b,i)=>z.file('xl/worksheets/sheet'+(i+1)+'.xml',bladXml(Object.assign({eerste:i===0},b))));
  return z.generateAsync({type:'uint8array',compression:'DEFLATE'});
}

/* De bladen. Blad 'Inkoop en kosten' heeft in A t/m J precies de kolommen die de boekhouder gebruikt. */
function bladen(d,ctx,P,ctl){
  const T=totalen(d),mn=maandNaam(d.maand);
  const betaald=m=>m==='contant'?'Contant':m==='pin'?'Pin':m==='bank'?'Bank':m==='tikkie'?'Tikkie':(m||'');
  /* 1. Overzicht */
  const ov=[[{v:'Administratie '+mn,s:S.titel}],[BEDRIJF.naam+' · '+BEDRIJF.adres+' · KvK '+BEDRIJF.kvk+' · btw '+BEDRIJF.btw],[ctx.statusTekst||''],[],
    [cK('Verkopen'),cK('Aantal'),cK('Omzet incl. btw'),cK('Inkoop'),cK('Marge'),cK('Btw'),cK('Winst')],
    ['Tweedehands (margeregeling)',T.th.n,cE(T.th.omzet),cE(T.th.inkoop),cE(T.th.marge),cE(T.th.btw),cE(T.th.winst)],
    ['Nieuw (21% btw)',T.nw.n,cE(T.nw.omzet),cE(T.nw.inkoop),null,cE(T.nw.btw),cE(T.nw.winst)]];
  if(T.terug.n)ov.push(['Terugbetalingen webshop',T.terug.n,cE(T.terug.bedrag),null,null,cE(T.terug.btw),null]);
  if(T.afb.n)ov.push(['Afgeboekt (weggegooid of afgestort)',T.afb.n,null,cE(T.afb.inkoop),null,null,cE(-T.afb.inkoop)]);
  if(T.extra.n)ov.push(['Overige inkomsten (fooi, etage)',T.extra.n,cE(T.extra.bedrag)]);
  ov.push([],[cK('Inkoop en kosten'),cK('Aantal'),cK('Bedrag'),cK('Zonder btw'),cK('Btw 9%'),cK('Btw 21%')],
    ['Kostenbonnen en facturen',T.kosten.n,cE(T.kosten.bedrag),cE(T.kosten.zonder),cE(T.kosten.btw9),cE(T.kosten.btw21)],
    ['Ingekochte meubels (tweedehands)',T.inkopen.n,cE(T.inkopen.bedrag),cE(T.inkopen.bedrag)],
    [],[cK('Btw in dit kwartaal'),cK(''),cK('Bedrag')],
    ['Af te dragen over de marge (tweedehands)',null,cE(T.th.btw)],
    ['Af te dragen over verkoop nieuw (21%)',null,cE(r2(T.nw.btw+T.terug.btw))],
    ['Voorbelasting op kosten (9% en 21%)',null,cE(r2(T.kosten.btw9+T.kosten.btw21))],
    [],[cK('Bank'),cK('Regels'),cK('Bij'),cK('Af'),cK('Nog zonder stuk')],
    [T.bank.n?'Bankregels in dit kwartaal':'Geen bankbestand ingelezen voor dit kwartaal',T.bank.n,cE(T.bank.bij),cE(T.bank.af),T.bank.open],
    [],[cK('Aandachtspunten'),cK('Aantal'),cK('Toelichting')]);
  if(!ctl.length)ov.push(['Geen aandachtspunten: alle stukken zijn aanwezig.']);
  for(const c of ctl){ov.push([c.titel,c.regels.length||null,c.uitleg]);for(const r of c.regels)ov.push(['   '+(r.d?datum(r.d)+'  ':'')+r.t,null,r.b==null?null:cE(r.b)]);}
  ov.push([],[cV('Toelichting bij de bladen')],
    ['Inkoop en kosten: kolom A t/m J zijn de vaste kolommen. Btw 9% en btw 21% zijn de btw-bedragen van de bon. Btw 0% is het bedrag waar geen btw op zit.'],
    ['Bij een verkocht tweedehands meubel staat in kolom D de inkoopbon, in kolom E de margefactuur en in kolom J de btw over de marge (21/121 van verkoop min inkoop).'],
    ['Verkopen: alle verkopen van het kwartaal, met bij tweedehands de inkoopgegevens en bij nieuw de btw van 21%.'],
    ['Kolom Bestand verwijst naar het stuk in de mappen van dit dossier.'],
    ['De btw-regels hierboven zijn een telling van dit kwartaal, geen aangifte.']);
  /* 2. Inkoop en kosten */
  const kop=['Datum','Naam winkel','Omschrijving','Factuurnummer','Factuurnummer margefactuur','Bedrag','Btw inkoop 0%','Btw inkoop 9%','Btw inkoop 21%','Btw marge 21% van winstmarge','Soort','Betaald met','Bestand','Let op'];
  const ik=[kop.map(cK)];
  for(const k of d.kosten||[]){
    const geenBtw=num(k.btw21)===0&&num(k.btw9)===0;
    ik.push([cD(k.d),k.winkel||'',[k.oms,k.cat].filter(Boolean).join(' · '),k.nr||'',null,cE(k.bedrag),geenBtw?cE(k.bedrag):null,num(k.btw9)?cE(k.btw9):null,num(k.btw21)?cE(k.btw21):null,null,
      k.soort==='bon'?'Kostenbon':'Kostenfactuur',betaald(k.betaald),P.kosten[k.soort+':'+k.id]||'',
      (!k.pdf&&!k.foto?'Geen bon of factuur opgeslagen. ':'')+(k.bedrag==null?'Bedrag ontbreekt. ':'')+(k.soort==='factuur'&&geenBtw&&num(k.bedrag)>0?'Geen btw op de factuur: buitenland of verlegd? ':'')]);
  }
  for(const i of d.inkopen||[])ik.push([cD(i.d),i.verkoper||'Particulier (inkoop meubel)',[i.naam,i.art].filter(Boolean).join(' · '),i.bon||'',null,cE(i.prijs),cE(i.prijs),null,null,null,
    'Inkoop meubel',betaald(i.betaald),P.inkoop[i.id]||'',(!i.b1&&!i.b2?'Geen bewijsfoto. ':'')+(num(i.prijs)===0?'Geen inkoopprijs. ':'')+(i.deel?'Deel van een partij. ':'')]);
  for(const v of (d.verkopen||[]).filter(v=>isMarge(v)&&v.soort!=='terugbetaling'))ik.push([cD(v.d),v.klant||'',v.product||'',(v.item&&v.item.bon)||'',v.factuur||'',cE(v.omzet),null,null,null,cE(v.btw),
    v.soort==='afboeking'?'Afboeking':'Verkoop marge','',P.marge[v.id]||'',v.soort==='afboeking'?'Afgeboekt, geen verkoop. ':(num(v.inkoop)===0?'Geen inkoopprijs bekend. ':'')]);
  const n=ik.length;
  if(n>1){const sm=(ci,w)=>({v:w,s:S.euroVet,f:'SUM('+kolLetter(ci)+'2:'+kolLetter(ci)+n+')'});
    const kol=ci=>r2(ik.slice(1).reduce((s,r)=>s+(r[ci]&&typeof r[ci]==='object'?num(r[ci].v):0),0));
    ik.push([cV('Totaal'),null,null,null,null,null,sm(6,kol(6)),sm(7,kol(7)),sm(8,kol(8)),sm(9,kol(9))]);}
  /* 3. Verkopen */
  const vk=[['Datum','Factuurnummer','Klant','Product','Lijn','Kanaal','Verkoopprijs incl. btw','Inkoopprijs','Inkoopbon','Inkoopdatum','Marge','Btw over marge','Btw 21% (nieuw)','Omzet excl. btw (nieuw)','Winst','Nog open','Soort','Bestand','Contract','Contract getekend'].map(cK)];
  for(const v of d.verkopen||[]){
    const m=isMarge(v),fnr=v.factuur||((v.gf||[]).map(g=>g.nr).filter(Boolean).join(', '));
    vk.push([cD(v.d),fnr||'',v.klant||'',v.product||'',m?'Tweedehands':'Nieuw',v.kanaal||'',cE(v.omzet),cE(v.inkoop),(v.item&&v.item.bon)||'',v.item?cD(v.item.d):null,
      m?cE(num(v.omzet)-num(v.inkoop)):null,m?cE(v.btw):null,m?null:cE(v.btw),m?null:cE(num(v.omzet)-num(v.btw)),cE(v.winst),num(v.open)>0?cE(v.open):null,
      v.soort==='afboeking'?'Afboeking':v.soort==='terugbetaling'?'Terugbetaling':'Verkoop',(P.verkoop[v.id]||[]).join(', '),(P.contract[v.id]||[]).join(', ')||((v.ct||[]).map(c=>c.nr).filter(Boolean).join(', ')),(v.ct||[]).length?((v.ct||[]).every(c=>c.getekend)?'Ja':'Nee'):'']);
  }
  const vn=vk.length;
  if(vn>1){const sm=(ci)=>({v:r2(vk.slice(1).reduce((s,r)=>s+(r[ci]&&typeof r[ci]==='object'?num(r[ci].v):0),0)),s:S.euroVet,f:'SUM('+kolLetter(ci)+'2:'+kolLetter(ci)+vn+')'});
    vk.push([cV('Totaal'),null,null,null,null,null,sm(6),sm(7),null,null,sm(10),sm(11),sm(12),sm(13),sm(14),sm(15)]);}
  if((d.extra||[]).length){vk.push([],[cV('Overige inkomsten')],['Datum','Soort','Bij factuur','Toelichting','','','Bedrag'].map(cK));
    for(const e of d.extra)vk.push([cD(e.d),e.soort||'',e.factuur||'',e.notitie||'',null,null,cE(e.bedrag)]);}
  const uit=[
    {naam:'Overzicht',breedtes:[46,10,18,16,14,14,14],rijen:ov},
    {naam:'Inkoop en kosten',breedtes:[11,26,34,18,20,12,12,12,12,16,16,12,46,34],rijen:ik,vries:1,kopRij:0,filter:n>1?'A1:N'+n:null},
    {naam:'Verkopen',breedtes:[11,18,22,32,13,13,14,12,12,12,12,12,12,14,12,11,13,40,40,12],rijen:vk,vries:1,kopRij:0,filter:vn>1?'A1:T'+vn:null}];
  /* 4. Bank */
  const B=(d.bank&&d.bank.regels)||[];
  if(B.length){
    const STATUS={open:'Nog doen',voorstel:'Voorstel, nog bevestigen'};
    const bk=[['Datum','Naam','Omschrijving','Bedrag','Stand','Gekoppeld aan','Toelichting'].map(cK)];
    for(const b of B)bk.push([cD(b.d),b.naam||'',b.oms||'',cE(b.bedrag),STATUS[b.status]||'Geregeld',b.stukken||b.rubriek||'',b.toel||'']);
    uit.push({naam:'Bank',breedtes:[11,28,50,12,22,30,30],rijen:bk,vries:1,kopRij:0,filter:'A1:G'+bk.length});
  }
  return uit;
}

/* ---------- PDF ---------- */
/* De standaardletter van jsPDF kent alleen West-Europese tekens; de rest wordt vereenvoudigd. */
function pdfTekst(s){
  return String(s==null?'':s).replace(/[\u2018\u2019]/g,"'").replace(/[\u201C\u201D]/g,'"').replace(/[\u2013\u2014\u2212]/g,'-').replace(/\u2026/g,'...')
    .replace(/[^\u0020-\u007E\u00A0-\u00FF\u20AC]/g,c=>{const b=c.normalize('NFKD').replace(/[\u0300-\u036f]/g,'');return /^[\u0020-\u007E]+$/.test(b)?b:'';});
}
function nieuwPdf(jsPDF,titel,sub){
  const doc=new jsPDF({unit:'mm',format:'a4'});
  const T={doc:doc,y:0,pagina:1,
    kop(){
      doc.setFillColor(232,119,34);doc.rect(0,0,210,3,'F');
      doc.setFont('helvetica','bold');doc.setFontSize(9);doc.setTextColor(232,119,34);doc.text('NIJHOF BROTHERS',15,12);
      doc.setFont('helvetica','normal');doc.setFontSize(8);doc.setTextColor(100,116,139);
      doc.text(pdfTekst(BEDRIJF.adres+'  ·  KvK '+BEDRIJF.kvk+'  ·  btw '+BEDRIJF.btw),195,12,{align:'right'});
      T.y=22;
    },
    ruimte(h){if(T.y+h>282){doc.addPage();T.pagina++;T.kop();}},
    titel(t,s){doc.setFont('helvetica','bold');doc.setFontSize(18);doc.setTextColor(36,36,36);doc.text(pdfTekst(t),15,T.y+6);T.y+=11;
      if(s){doc.setFont('helvetica','normal');doc.setFontSize(10);doc.setTextColor(100,116,139);const l=doc.splitTextToSize(pdfTekst(s),180);doc.text(l,15,T.y+2);T.y+=l.length*4.6+3;}
      T.y+=3;},
    kopje(t){T.ruimte(16);T.y+=3;doc.setFillColor(232,119,34);doc.rect(15,T.y,1.2,5,'F');doc.setFont('helvetica','bold');doc.setFontSize(10.5);doc.setTextColor(36,36,36);doc.text(pdfTekst(t).toUpperCase(),19,T.y+4);T.y+=9;},
    rij(label,waarde,o){o=o||{};T.ruimte(8);doc.setFontSize(10);doc.setFont('helvetica','normal');doc.setTextColor(100,116,139);doc.text(pdfTekst(label),15,T.y+4);
      doc.setTextColor(36,36,36);doc.setFont('helvetica',o.vet?'bold':'normal');
      if(o.rechts)doc.text(pdfTekst(waarde),195,T.y+4,{align:'right'});
      else{const l=doc.splitTextToSize(pdfTekst(waarde||'-'),125);doc.text(l,70,T.y+4);T.y+=(l.length-1)*4.6;}
      T.y+=7;doc.setDrawColor(241,245,249);doc.setLineWidth(0.2);doc.line(15,T.y,195,T.y);},
    alinea(t,o){o=o||{};doc.setFont('helvetica',o.vet?'bold':'normal');doc.setFontSize(o.klein?8.5:9.5);doc.setTextColor(o.grijs?100:36,o.grijs?116:36,o.grijs?139:36);
      const l=doc.splitTextToSize(pdfTekst(t),o.breed||180);for(const r of l){T.ruimte(5);doc.text(r,o.x||15,T.y+3.5);T.y+=o.klein?4:4.6;}T.y+=1.5;},
    /* kolommen: [{t:'Kop', w:mm, r:rechts uitlijnen}] */
    tabel(kolommen,rijen,o){o=o||{};
      const kopRij=()=>{T.ruimte(10);doc.setFont('helvetica','bold');doc.setFontSize(8);doc.setTextColor(100,116,139);let x=15;
        for(const k of kolommen){doc.text(pdfTekst(k.t).toUpperCase(),k.r?x+k.w:x,T.y+4,k.r?{align:'right'}:undefined);x+=k.w;}
        T.y+=6;doc.setDrawColor(232,119,34);doc.setLineWidth(0.4);doc.line(15,T.y,195,T.y);T.y+=1;};
      kopRij();
      rijen.forEach((rij,ri)=>{
        const vet=o.laatsteVet&&ri===rijen.length-1;
        doc.setFont('helvetica',vet?'bold':'normal');doc.setFontSize(9);
        const cellen=kolommen.map((k,i)=>doc.splitTextToSize(pdfTekst(rij[i]==null?'':rij[i]),k.w-2));
        const h=Math.max.apply(null,cellen.map(c=>c.length))*4.2+2.6;
        if(T.y+h>282){doc.addPage();T.pagina++;T.kop();kopRij();doc.setFont('helvetica',vet?'bold':'normal');doc.setFontSize(9);}
        doc.setTextColor(36,36,36);let x=15;
        cellen.forEach((c,i)=>{const k=kolommen[i];doc.text(c,k.r?x+k.w:x,T.y+4.2,k.r?{align:'right'}:undefined);x+=k.w;});
        T.y+=h;doc.setDrawColor(241,245,249);doc.setLineWidth(0.2);doc.line(15,T.y,195,T.y);
      });
      T.y+=4;},
    klaar(voet){const n=doc.getNumberOfPages();for(let i=1;i<=n;i++){doc.setPage(i);doc.setFont('helvetica','normal');doc.setFontSize(8);doc.setTextColor(148,163,184);
        doc.text(pdfTekst(voet||''),15,291);doc.text('Pagina '+i+' van '+n,195,291,{align:'right'});}
      return new Uint8Array(doc.output('arraybuffer'));}
  };
  T.kop();if(titel)T.titel(titel,sub);
  return T;
}
function soortBeeld(u8){
  if(!u8||u8.length<12)return null;
  if(u8[0]===0xFF&&u8[1]===0xD8)return 'JPEG';
  if(u8[0]===0x89&&u8[1]===0x50&&u8[2]===0x4E&&u8[3]===0x47)return 'PNG';
  return null;
}
const isPdf=u8=>!!u8&&u8.length>4&&u8[0]===0x25&&u8[1]===0x50&&u8[2]===0x44&&u8[3]===0x46;
/* Foto op een eigen pagina, zo groot als past. Geeft false als het formaat niet in een PDF kan. */
function fotoPagina(T,u8,bijschrift){
  const soort=soortBeeld(u8);if(!soort)return false;
  const doc=T.doc;
  try{
    const p=doc.getImageProperties(u8);
    doc.addPage();T.pagina++;T.kop();
    if(bijschrift){doc.setFont('helvetica','bold');doc.setFontSize(10);doc.setTextColor(36,36,36);doc.text(pdfTekst(bijschrift),15,T.y+3);T.y+=8;}
    const maxW=180,maxH=282-T.y-4,f=Math.min(maxW/p.width,maxH/p.height),w=p.width*f,h=p.height*f;
    doc.addImage(u8,soort,15+(maxW-w)/2,T.y,w,h,undefined,'FAST');
    T.y+=h+4;return true;
  }catch(e){return false;}
}
function overzichtPdf(jsPDF,d,ctx,ctl,inhoud){
  const T=nieuwPdf(jsPDF,'Overzicht '+maandNaam(d.maand),BEDRIJF.naam+'. '+(ctx.statusTekst||'')),t=totalen(d);
  T.kopje('Verkopen');
  const vr=[['Tweedehands (margeregeling)',t.th.n,eur(t.th.omzet),eur(t.th.inkoop),eur(t.th.btw),eur(t.th.winst)],['Nieuw (21% btw)',t.nw.n,eur(t.nw.omzet),eur(t.nw.inkoop),eur(t.nw.btw),eur(t.nw.winst)]];
  if(t.terug.n)vr.push(['Terugbetalingen webshop',t.terug.n,eur(t.terug.bedrag),'',eur(t.terug.btw),'']);
  if(t.afb.n)vr.push(['Afgeboekt',t.afb.n,'',eur(t.afb.inkoop),'',eur(-t.afb.inkoop)]);
  if(t.extra.n)vr.push(['Overige inkomsten (fooi, etage)',t.extra.n,eur(t.extra.bedrag),'','','']);
  T.tabel([{t:'',w:62},{t:'Aantal',w:16,r:1},{t:'Omzet incl.',w:27,r:1},{t:'Inkoop',w:25,r:1},{t:'Btw',w:24,r:1},{t:'Winst',w:26,r:1}],vr);
  T.kopje('Inkoop en kosten');
  T.tabel([{t:'',w:62},{t:'Aantal',w:16,r:1},{t:'Bedrag',w:27,r:1},{t:'Zonder btw',w:25,r:1},{t:'Btw 9%',w:24,r:1},{t:'Btw 21%',w:26,r:1}],
    [['Kostenbonnen en facturen',t.kosten.n,eur(t.kosten.bedrag),eur(t.kosten.zonder),eur(t.kosten.btw9),eur(t.kosten.btw21)],['Ingekochte meubels (tweedehands)',t.inkopen.n,eur(t.inkopen.bedrag),eur(t.inkopen.bedrag),'','']]);
  T.kopje('Btw in dit kwartaal');
  T.rij('Af te dragen over de marge (tweedehands)',eur(t.th.btw),{rechts:1});
  T.rij('Af te dragen over verkoop nieuw (21%)',eur(r2(t.nw.btw+t.terug.btw)),{rechts:1});
  T.rij('Voorbelasting op kosten (9% en 21%)',eur(r2(t.kosten.btw9+t.kosten.btw21)),{rechts:1});
  T.alinea('Dit is een telling van de stukken in dit kwartaal, geen aangifte.',{klein:1,grijs:1});
  T.kopje('Bank');
  if(t.bank.n){T.rij('Bankregels in dit kwartaal',String(t.bank.n),{rechts:1});T.rij('Bijgeschreven',eur(t.bank.bij),{rechts:1});T.rij('Afgeschreven',eur(t.bank.af),{rechts:1});T.rij('Regels nog zonder stuk',String(t.bank.open),{rechts:1});}
  else T.alinea('Voor dit kwartaal is geen bankbestand ingelezen.');
  T.kopje('Aandachtspunten');
  if(!ctl.length)T.alinea('Geen aandachtspunten: alle stukken zijn aanwezig.');
  for(const c of ctl){T.ruimte(14);T.alinea((c.regels.length?c.regels.length+' × ':'')+c.titel,{vet:1});T.alinea(c.uitleg,{grijs:1,klein:1});
    for(const r of c.regels)T.alinea('•  '+(r.d?datum(r.d)+'   ':'')+r.t+(r.b==null?'':'   '+eur(r.b)),{x:19,breed:174,klein:1});}
  T.kopje('In dit dossier');
  T.tabel([{t:'Onderdeel',w:120},{t:'Aantal',w:60,r:1}],inhoud.map(i=>[i.naam,i.tekst]));
  return T.klaar('Overzicht '+maandNaam(d.maand)+' · '+BEDRIJF.naam);
}
const betaaldTekst=m=>m==='contant'?'Contant':m==='pin'?'Pin':m==='bank'?'Bank':m==='tikkie'?'Tikkie':'-';
function inkoopbonPdf(jsPDF,i,fotos){
  const T=nieuwPdf(jsPDF,'Inkoopbon '+(i.bon||''),'Interne registratie van de inkoop van een tweedehands meubel.');
  T.rij('Inkoopbon',i.bon||'-',{vet:1});T.rij('Artikelnummer',i.art||'-',{vet:1});T.rij('Meubel',i.naam||'-',{vet:1});
  T.rij('Categorie',i.cat||'-');if(i.stof)T.rij('Stof',i.stof);if(i.verkoper)T.rij('Gekocht van',i.verkoper);if(i.locatie)T.rij('Adres inkoop',i.locatie);
  T.rij('Inkoopdatum',datum(i.d));T.rij('Betaald met',betaaldTekst(i.betaald));
  T.y+=3;T.rij('Inkoopprijs',eur(i.prijs),{vet:1,rechts:1});
  if(i.notitie){T.y+=3;T.alinea('Notitie: '+i.notitie);}
  T.y+=2;T.alinea(fotos.length?'Het inkoopbewijs staat op de volgende pagina'+(fotos.length>1?"'s":'')+'.':'Bij deze inkoop is geen foto van het inkoopbewijs opgeslagen.',{grijs:1,klein:1});
  const los=[];fotos.forEach((f,n)=>{if(!fotoPagina(T,f,'Inkoopbewijs '+(n+1)+' bij '+(i.bon||i.naam||'')))los.push(f);});
  return {pdf:T.klaar('Inkoopbon '+(i.bon||'')+' · '+BEDRIJF.naam),los:los};
}
function margePdf(jsPDF,v,fotos){
  const afb=v.soort==='afboeking',marge=r2(num(v.omzet)-num(v.inkoop));
  const T=nieuwPdf(jsPDF,afb?'Afboeking '+(v.factuur||''):'Margeblad '+(v.factuur||''),'Intern stuk voor de boekhouding, niet voor de klant. Inkoop en verkoop van één tweedehands meubel onder de margeregeling.');
  T.kopje('Meubel');T.rij('Omschrijving',v.product||'-',{vet:1});T.rij('Artikelnummer',(v.item&&v.item.art)||'-');
  T.kopje('Inkoop');T.rij('Inkoopbon',(v.item&&v.item.bon)||'-');if(v.item&&v.item.verkoper)T.rij('Gekocht van',v.item.verkoper);if(v.item&&v.item.adres)T.rij('Adres inkoop',v.item.adres);T.rij('Inkoopdatum',v.item?datum(v.item.d):'-');T.rij('Betaald met',betaaldTekst(v.item&&v.item.betaald));T.rij('Inkoopprijs',eur(v.inkoop),{rechts:1,vet:1});
  T.kopje(afb?'Afboeking':'Verkoop');T.rij(afb?'Nummer':'Factuur',v.factuur||'-');T.rij('Datum',datum(v.d));
  if(!afb){T.rij('Klant',v.klant||'-');if(v.kanaal)T.rij('Verkocht via',v.kanaal);
    if(num(v.diensten)){T.rij('Verkoopprijs meubel',eur(v.prijs),{rechts:1});T.rij('Bezorging en diensten',eur(v.diensten),{rechts:1});}
    T.rij('Totaal van de klant ontvangen',eur(v.omzet),{rechts:1,vet:1});
    T.kopje('Berekening');T.rij('Marge (verkoop min inkoop)',eur(marge),{rechts:1});T.rij('Btw over de marge (21/121)',eur(v.btw),{rechts:1,vet:1});T.rij('Winst na btw',eur(v.winst),{rechts:1});
    if(marge<0)T.alinea('De marge is negatief: er is geen btw verschuldigd over deze verkoop.',{grijs:1,klein:1});
    if(num(v.inkoop)===0)T.alinea('Let op: er is geen inkoopprijs bekend, de btw is over de hele verkoopprijs gerekend.',{klein:1});
  }else{T.alinea('Dit meubel is niet verkocht maar afgeboekt (weggegooid of afgestort). De inkoopprijs van '+eur(v.inkoop)+' is verlies.');}
  T.y+=2;T.alinea(fotos.length?'Het inkoopbewijs staat op de volgende pagina'+(fotos.length>1?"'s":'')+'.':'Bij dit meubel is geen foto van het inkoopbewijs opgeslagen.',{grijs:1,klein:1});
  fotos.forEach((f,n)=>fotoPagina(T,f,'Inkoopbewijs '+(n+1)+' bij '+((v.item&&v.item.bon)||v.product||'')));
  return T.klaar((afb?'Afboeking ':'Margeblad ')+(v.factuur||'')+' · '+BEDRIJF.naam);
}
function fotoPdf(jsPDF,u8,titel){
  const T=nieuwPdf(jsPDF,null),doc=T.doc,soort=soortBeeld(u8);if(!soort)return null;
  try{const p=doc.getImageProperties(u8);doc.setFont('helvetica','bold');doc.setFontSize(10);doc.setTextColor(36,36,36);doc.text(pdfTekst(titel),15,T.y+3);T.y+=8;
    const f=Math.min(180/p.width,(282-T.y-4)/p.height),w=p.width*f,h=p.height*f;doc.addImage(u8,soort,15+(180-w)/2,T.y,w,h,undefined,'FAST');
    return T.klaar(titel);}catch(e){return null;}
}

/* ---------- bibliotheken pas laden als ze nodig zijn ---------- */
const LIBS=[['JSZip','https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js'],['jspdf','https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js']];
function laadScript(src){return new Promise((ok,fout)=>{const s=document.createElement('script');s.src=src;s.onload=()=>ok();s.onerror=()=>fout(new Error('De bouwsteen voor het dossier kon niet worden geladen. Controleer de verbinding.'));document.head.appendChild(s);});}
async function laadLibs(){for(const l of LIBS)if(!window[l[0]])await laadScript(l[1]);return {JSZip:window.JSZip,jsPDF:window.jspdf.jsPDF};}

/* ---------- het dossier bouwen ----------
   o.data: het kwartaalgegevens (vastgesteld of actueel) · o.ctx: {vandaag, statusTekst} · o.haal(bucket, pad) -> Promise<ArrayBuffer>
   o.voortgang(tekst, gedaan, totaal) · o.libs (optioneel, voor tests) */
/* Eén los blad opmaken (margeblad of inkoopbon), voor het scherm Documenten. */
async function blad(soort,x,haal){
  const libs=await laadLibs(),bron=soort==='marge'?x.item:x,fotos=[];
  for(const pad of [bron&&bron.b1,bron&&bron.b2])if(pad){try{fotos.push(new Uint8Array(await haal('inkoop-bewijzen',pad)));}catch(e){}}
  return soort==='marge'?margePdf(libs.jsPDF,x,fotos):inkoopbonPdf(libs.jsPDF,x,fotos).pdf;
}
async function bouw(o){
  const d=o.data,ctx=o.ctx||{},meld=o.voortgang||(()=>{});
  meld('Voorbereiden',0,1);
  const libs=o.libs||await laadLibs(),JSZip=libs.JSZip,jsPDF=libs.jsPDF;
  const P=plan(d),ctl=controle(d,ctx),mislukt=[];
  const mapNaam='Dossier '+code(d.maand)+' '+veilig((o.org&&o.org.naam)||'Nijhof Brothers',40);
  const zip=new JSZip(),root=zip.folder(mapNaam);
  /* alles wat uit de opslag moet komen, elk bestand één keer */
  const nodig={};const vraag=(bucket,pad)=>{if(pad)nodig[bucket+'|'+pad]={bucket:bucket,pad:pad};};
  for(const k of d.kosten||[]){vraag('bonnetjes',k.pdf||k.foto);}
  for(const i of d.inkopen||[]){vraag('inkoop-bewijzen',i.b1);vraag('inkoop-bewijzen',i.b2);vraag('inkoop-bewijzen',i.bonpdf);}
  for(const v of d.verkopen||[])if(isMarge(v)&&v.item){vraag('inkoop-bewijzen',v.item.b1);vraag('inkoop-bewijzen',v.item.b2);}
  for(const f of P.facturen)vraag(f.bucket,f.pad);
  for(const f of P.contracten)vraag(f.bucket,f.pad);
  const lijst=Object.keys(nodig),binnen={};let gedaan=0;
  const werk=async()=>{while(lijst.length){const sleutel=lijst.shift(),n=nodig[sleutel];
    try{binnen[sleutel]=new Uint8Array(await o.haal(n.bucket,n.pad));}catch(e){binnen[sleutel]=null;mislukt.push(n.pad.split('/').pop());}
    gedaan++;meld('Stukken ophalen',gedaan,Object.keys(nodig).length);}};
  await Promise.all([werk(),werk(),werk(),werk()]);
  const pak=(bucket,pad)=>pad?binnen[bucket+'|'+pad]:null;
  const tel={kosten:0,inkoop:0,verkoop:0,marge:0,contract:0};
  /* 1 kostenbonnen en facturen */
  meld('Kostenbonnen klaarzetten',0,1);
  for(const k of d.kosten||[]){
    const naam=P.kosten[k.soort+':'+k.id];if(!naam)continue;
    const u8=pak('bonnetjes',k.pdf||k.foto);if(!u8)continue;
    if(isPdf(u8)){root.file(naam,u8);tel.kosten++;}
    else{const pdf=fotoPdf(jsPDF,u8,[datum(k.d),k.winkel,k.oms].filter(Boolean).join(' · '));
      if(pdf){root.file(naam,pdf);tel.kosten++;}else{root.file(naam.replace(/\.pdf$/,'')+'.'+(String(k.pdf||k.foto).split('.').pop()||'jpg'),u8);tel.kosten++;}}
  }
  /* 2 inkoopbonnen */
  meld('Inkoopbonnen maken',0,1);
  for(const i of d.inkopen||[]){
    const fotos=[pak('inkoop-bewijzen',i.b1),pak('inkoop-bewijzen',i.b2)].filter(Boolean);
    /* is de bon van het moment van inkoop bewaard, dan gaat die mee; de bewijsfoto's komen er los naast */
    const origineel=i.bonpdf?pak('inkoop-bewijzen',i.bonpdf):null;
    if(origineel&&isPdf(origineel)){
      root.file(P.inkoop[i.id],origineel);tel.inkoop++;
      fotos.forEach((f,n)=>root.file(P.inkoop[i.id].replace(/\.pdf$/,'')+' bewijs '+(n+1)+'.jpg',f));
      continue;
    }
    const uit=inkoopbonPdf(jsPDF,i,fotos);
    root.file(P.inkoop[i.id],uit.pdf);tel.inkoop++;
    uit.los.forEach((f,n)=>root.file(P.inkoop[i.id].replace(/\.pdf$/,'')+' bewijs '+(n+1)+'.jpg',f));
  }
  /* 3 verkoopfacturen */
  meld('Verkoopfacturen klaarzetten',0,1);
  for(const f of P.facturen){const u8=pak(f.bucket,f.pad);if(u8){root.file(f.naam,u8);tel.verkoop++;}}
  /* 4 margebladen */
  meld('Margebladen maken',0,1);
  for(const v of d.verkopen||[]){
    if(!P.marge[v.id])continue;
    const fotos=v.item?[pak('inkoop-bewijzen',v.item.b1),pak('inkoop-bewijzen',v.item.b2)].filter(Boolean):[];
    root.file(P.marge[v.id],margePdf(jsPDF,v,fotos));tel.marge++;
  }
  /* 5 contracten */
  for(const f of P.contracten){const u8=pak(f.bucket,f.pad);if(u8){root.file(f.naam,u8);tel.contract++;}}
  /* Excel en overzicht */
  meld('Excel en overzicht maken',0,1);
  const mn=maandNaam(d.maand);
  root.file('01 Administratie '+mn+'.xlsx',await maakXlsx(JSZip,bladen(d,ctx,P,ctl)));
  const inhoud=[{naam:'01 Administratie '+mn+'.xlsx',tekst:'Excel'},{naam:MAP.kosten,tekst:tel.kosten+' van '+(d.kosten||[]).length},{naam:MAP.inkoop,tekst:String(tel.inkoop)},
    {naam:MAP.verkoop,tekst:String(tel.verkoop)},{naam:MAP.marge,tekst:String(tel.marge)}];
  if(P.contracten.length)inhoud.push({naam:MAP.contract,tekst:tel.contract===P.contracten.length?String(tel.contract):tel.contract+' van '+P.contracten.length});
  if(mislukt.length)ctl.push({code:'ophalen_mislukt',ernst:'mist',titel:'Stuk kon niet worden opgehaald',uitleg:'Deze bestanden staan wel in de administratie, maar konden niet in het dossier worden gezet.',regels:mislukt.map(m=>({t:m,d:null,b:null}))});
  root.file('00 Overzicht '+mn+'.pdf',overzichtPdf(jsPDF,d,ctx,ctl,inhoud));
  meld('Dossier inpakken',0,1);
  const blob=await zip.generateAsync({type:'blob',compression:'DEFLATE',compressionOptions:{level:6}},m=>meld('Dossier inpakken',Math.round(m.percent),100));
  return {blob:blob,naam:mapNaam+'.zip',tel:tel,mislukt:mislukt,controle:ctl};
}

window.NBDossier={blad:blad,totalen:totalen,controle:controle,plan:plan,bouw:bouw,maandNaam:maandNaam,code:code,laatsteDag:laatsteDag,volgendeMaand:volgendeMaand,datum:datum,_bladen:bladen,_maakXlsx:maakXlsx};
})();
