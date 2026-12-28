(()=>{var Si=new Set(["document","page","selection"]);function Ai(o){return!!o&&typeof o=="object"&&!Array.isArray(o)}function Ht(o,s){if(!(o.runId===void 0||o.runId===null)){if(typeof o.runId!="number"||!Number.isFinite(o.runId))throw new TypeError(`${s}: runId must be a finite number`);return o.runId}}function Ft(o,s){if(!Array.isArray(o))throw new TypeError(`${s}: expected string[]`);for(let I=0;I<o.length;I+=1)if(typeof o[I]!="string")throw new TypeError(`${s}[${I}]: expected string`);return o}function bi(o){if(!Number.isSafeInteger(o.tick)||o.tick<=0)throw new TypeError("scan-tick: bad tick");return{type:"scan-tick",tick:o.tick}}function zt(o){if(o==null)return null;if(!Ai(o)||typeof o.type!="string")throw new TypeError("UiToHostMessage: expected object with string type");switch(o.type){case"scan-tick":return bi(o);case"cancel":{let s=Ht(o,"cancel");return s!==void 0?{type:"cancel",runId:s}:{type:"cancel"}}case"focus-node":{if(typeof o.id!="string"||o.id.length===0)throw new TypeError("focus-node: id must be a non-empty string");return{type:"focus-node",id:o.id}}case"resolve-nodes":return{type:"resolve-nodes",nodeIds:Ft(o.nodeIds,"resolve-nodes.nodeIds")};case"resize":{if(typeof o.height!="number"||!Number.isFinite(o.height))throw new TypeError("resize: height must be a finite number");return{type:"resize",height:o.height}}case"notify":{if(o.text!==void 0&&typeof o.text!="string")throw new TypeError("notify: text must be a string");if(o.error!==void 0&&typeof o.error!="string")throw new TypeError("notify: error must be a string");if(typeof o.text!="string"&&typeof o.error!="string")throw new TypeError("notify: text or error string is required");let s={type:"notify"};return typeof o.text=="string"&&(s.text=o.text),typeof o.error=="string"&&(s.error=o.error),s}case"export":{let s=Ht(o,"export"),I={type:"export"};if(s!==void 0&&(I.runId=s),o.nodeIds!==void 0&&(I.nodeIds=Ft(o.nodeIds,"export.nodeIds")),o.fileKey!==void 0&&o.fileKey!==null){if(typeof o.fileKey!="string")throw new TypeError("export: fileKey must be string or null");I.fileKey=o.fileKey}else o.fileKey===null&&(I.fileKey=null);if(o.scope!==void 0){if(typeof o.scope!="string"||!Si.has(o.scope))throw new TypeError("export: scope must be document, page, or selection");I.scope=o.scope}return I}default:throw new TypeError(`UiToHostMessage: unknown type ${JSON.stringify(o.type)}`)}}var ie={width:280,pad:12,btn:28},ke=ie.pad*2+ie.btn;var Le=32,vi=(Le-ie.btn)/2,xi=5,Ei=Le/2,ki=xi*Le+Ei,ot=4,_e=8,Ri=12,Di=Ri-ot;var _i=ot+_e,Li=ie.width-ie.pad*2,wi=160,$t=ke+Math.max(wi+_e,ki+ot*2+_e+Le+_e);async function Re(o,s,I){let w=new Array(o.length),O=0,D=async()=>{for(;O<o.length;){let G=O;O+=1,w[G]=await I(o[G],G)}};return await Promise.all(Array.from({length:Math.min(s,Math.max(1,o.length))},()=>D())),w}async function Kt(o,s={}){var mt,It,Tt,St,At,bt;let I={RECTANGLE:"ROUNDED_RECTANGLE",COMPONENT:"SYMBOL",COMPONENT_SET:"COMPONENT_SET",INSTANCE:"INSTANCE",FRAME:"FRAME",GROUP:"GROUP",TEXT:"TEXT",VECTOR:"VECTOR",ELLIPSE:"ELLIPSE",LINE:"LINE",BOOLEAN_OPERATION:"BOOLEAN_OPERATION",SECTION:"SECTION",SLICE:"SLICE",STAR:"STAR",POLYGON:"REGULAR_POLYGON",SLOT:"SLOT",TEXT_PATH:"TEXT_PATH",TRANSFORM_GROUP:"TRANSFORM",TABLE:"TABLE",TABLE_CELL:"TABLE_CELL",CONNECTOR:"CONNECTOR",STICKY:"STICKY",SHAPE_WITH_TEXT:"SHAPE_WITH_TEXT",WIDGET:"WIDGET",CODE_BLOCK:"CODE_BLOCK",MEDIA:"MEDIA",STAMP:"STAMP",HIGHLIGHT:"HIGHLIGHT",WASHI_TAPE:"WASHI_TAPE",SLIDE:"SLIDE",SLIDE_ROW:"SLIDE_ROW",SLIDE_GRID:"SLIDE_GRID",MODULE:"MODULE",CODE_INSTANCE:"CODE_INSTANCE",REPEATER:"REPEATER",CMS_RICH_TEXT:"CMS_RICH_TEXT"},w=new Set(["UNION","INTERSECT","SUBTRACT","EXCLUDE"]),O=new Set(["DROP_SHADOW","INNER_SHADOW","LAYER_BLUR","BACKGROUND_BLUR"]),D=new Set(["SOLID","IMAGE","GRADIENT_LINEAR","GRADIENT_RADIAL","GRADIENT_ANGULAR","GRADIENT_DIAMOND"]),G=new Set(["id","type","name","parent","children","removed","visible","locked","opacity","blendMode","width","height","x","y","rotation","relativeTransform","absoluteTransform","absoluteBoundingBox","absoluteRenderBounds","fills","strokes","strokeWeight","strokeTopWeight","strokeBottomWeight","strokeLeftWeight","strokeRightWeight","strokeAlign","strokeJoin","strokeCap","strokeMiterLimit","dashPattern","effects","cornerRadius","cornerSmoothing","topLeftRadius","topRightRadius","bottomLeftRadius","bottomRightRadius","constraints","clipsContent","isMask","maskType","layoutPositioning","layoutGrow","layoutAlign","layoutSizingHorizontal","layoutSizingVertical","minWidth","maxWidth","minHeight","maxHeight","overflowDirection","layoutMode","itemSpacing","layoutWrap","counterAxisSpacing","counterAxisAlignContent","primaryAxisAlignItems","counterAxisAlignItems","primaryAxisSizingMode","counterAxisSizingMode","paddingLeft","paddingTop","paddingBottom","paddingRight","itemReverseZIndex","strokesIncludedInLayout","layoutGrids","guides","backgrounds","boundVariables","fillStyleId","strokeStyleId","effectStyleId","textStyleId","reactions","exportSettings","description","arcData","pointCount","innerRadius","componentPropertyDefinitions","componentPropertyReferences","componentProperties","characters","paragraphIndent","paragraphSpacing","textDecoration","fontName","fontSize","letterSpacing","lineHeight","textCase","textAlignHorizontal","textAlignVertical","textAutoResize","textTruncation","maxLines","hyperlink","leadingTrim","listSpacing","vectorPaths","vectorNetwork","fillGeometry","strokeGeometry","booleanOperation","mainComponent","overrides","key","gridColumnCount","gridRowCount","gridColumnGap","gridRowGap","gridColumnAnchorIndex","gridRowAnchorIndex","gridColumnSpan","gridRowSpan","uniformScaleFactor","scaleFactor","overrideStash","detachedSymbolId","detachedInfo","propsAreBubbled","exposedInstances","nestedInstanceResizeEnabled","openTypeFeatures","listOptions","indentationLevel","fontWeight","isAsset","isExposedInstance","variantProperties","handleMirroring","annotations","overlayPositionType","overlayBackground","overlayBackgroundInteraction","connectorStart","connectorEnd","connectorLineType","connectorStartStrokeCap","connectorEndStrokeCap","text","textBackground"]),se=["constrainProportions","devStatus","playbackSettings"],H=a=>String(a&&a.message||a),b=(mt=s==null?void 0:s.payload)!=null?mt:{},he=!!(s!=null&&s.disableRaster||b!=null&&b.disableRaster),A=!!(s!=null&&s.disableImages||b!=null&&b.disableImages),m=!!(s!=null&&s.includeAbsoluteBounds||b!=null&&b.includeAbsoluteBounds),C=!!(s!=null&&s.expandInstances||b!=null&&b.expandInstances),_=Array.isArray(s==null?void 0:s.pluginNamespaces)?s.pluginNamespaces.filter(a=>typeof a=="string"&&a.length>0):Array.isArray(b==null?void 0:b.pluginNamespaces)?b.pluginNamespaces.filter(a=>typeof a=="string"&&a.length>0):[],$={},U=null,me=null,J=null;try{U=(It=o.fileKey)!=null?It:null}catch(a){$.fileKey=H(a)}try{me=(Tt=o.editorType)!=null?Tt:null}catch(a){$.editorType=H(a)}try{J=(At=(St=o.root)==null?void 0:St.name)!=null?At:null}catch(a){$.rootName=H(a)}let st=U?"plugin":"none",at=typeof(s==null?void 0:s.onProgress)=="function"?s.onProgress:null,dt=typeof(s==null?void 0:s.onImage)=="function"?s.onImage:null,ct=typeof(s==null?void 0:s.onSnapshot)=="function"?s.onSnapshot:null,Ie=typeof(s==null?void 0:s.isCancelled)=="function"?s.isCancelled:null,Z=()=>{if(Ie&&Ie()){let a=new Error("Export cancelled");throw a.cancelled=!0,a}},Yt=12,lt=Date.now(),Ge=async()=>{Z(),!(typeof setTimeout!="function"||Date.now()-lt<Yt)&&(typeof s.yieldToHost=="function"?await s.yieldToHost():await new Promise(y=>setTimeout(y,0)),Z(),lt=Date.now())},Te="scan",ae=0,ft=0,Se=0,ut=0,He=0,we={},Fe=Date.now(),Jt=Fe,pt=()=>{var y;let a=Date.now();we[Te]=((y=we[Te])!=null?y:0)+(a-Fe),Fe=a},Zt=50,gt=0,Ae=(a="",y=!1)=>{if(!at)return;let k=Date.now();!y&&Te==="scan"&&k-gt<Zt||(gt=k,at({phase:Te,done:ae,total:ft,weightDone:Se,weightTotal:ut,...a?{label:a}:{}}))},Ne=(a,y=0)=>{pt(),Te=a,ae=0,ft=y,Ae("",!0)},qt=(a,y,k)=>{dt?dt(y,k):a.push({path:y,b64:k})},ze=(a,y)=>{var k;return a?{r:a.r,g:a.g,b:a.b,a:(k=y!=null?y:a.a)!=null?k:1}:void 0},Qt=(a,y)=>{let[[k,j,R],[q,L,be]]=a,X=k*L-j*q;if(!Number.isFinite(X)||Math.abs(X)<1e-12)return null;let V=L/X,oe=-j/X,re=-q/X,Q=k/X,le=-(V*R+oe*be),xe=-(re*R+Q*be);return[[V*y[0][0]+oe*y[1][0],V*y[0][1]+oe*y[1][1],V*y[0][2]+oe*y[1][2]+le],[re*y[0][0]+Q*y[1][0],re*y[0][1]+Q*y[1][1],re*y[0][2]+Q*y[1][2]+xe]]},Oe=a=>{let[y,k]=a.replace(/^I/,"").split(":").map(Number);return{sessionID:y,localID:k}},ei=a=>(a==null?void 0:a[0])===137&&(a==null?void 0:a[1])===80?".png":(a==null?void 0:a[0])===255&&(a==null?void 0:a[1])===216?".jpg":(a==null?void 0:a[0])===71&&(a==null?void 0:a[1])===73?".gif":(a==null?void 0:a[0])===82&&(a==null?void 0:a[1])===73?".webp":".png",yt=async(a,y)=>{let k=new WeakMap,j=e=>(k.has(e)||k.set(e,e.getMainComponentAsync().catch(t=>(h(e.id,"mainComponent",H(t)),null))),k.get(e)),R={},q=[],L=new Map,be=new WeakMap,X=(e,t)=>{let i=be.get(e);return i||(i=new Map,be.set(e,i)),i.has(t)||i.set(t,JSON.stringify(e[t])),i.get(t)},V=new Map,oe=new Set,re=new Map,Q=new Set,le=[],xe=new Set,xt=new Set,fe=[],Ke=(e,t)=>{xt.has(e)||(xt.add(e),qt(q,e,t))},Et=e=>{let t=[],i=new Set;for(let n of e!=null?e:[])!n||!n.id||i.has(n.id)||(i.add(n.id),t.push(n));return t.filter(n=>{let u=new Set([n.id]),c=n.parent;for(;c&&c.id&&!u.has(c.id);){if(i.has(c.id))return!1;u.add(c.id),c=c.parent}return!0})},h=(e,t,i,n)=>{let u={id:e,member:t,reason:i};n!==void 0&&(u.detail=n),fe.push(u)},kt=(e,t,i)=>{var u;let n=(u=e==null?void 0:e.unit)!=null?u:e==null?void 0:e.units;if(n==="AUTO")return{units:"AUTO"};if(n==="PIXELS"||n==="PERCENT")return{value:e.value,units:n};h(t,i,"unknown NumberUnits variant",e)},ri=(e,t)=>(e!=null?e:[]).map(i=>{if(!i||typeof i!="object")return i;O.has(i.type)||h(t,"effects","unsupported effect type",i.type);let n={type:i.type,visible:i.visible!==!1};return i.blendMode!==void 0&&(n.blendMode=i.blendMode),i.color&&(n.color=ze(i.color)),i.offset&&(n.offset={x:i.offset.x,y:i.offset.y}),i.radius!==void 0&&(n.radius=i.radius),i.spread!==void 0&&(n.spread=i.spread),typeof i.showShadowBehindNode=="boolean"&&(n.showShadowBehindNode=i.showShadowBehindNode),n}),si=new Set(["VECTOR","ELLIPSE","STAR","POLYGON","LINE","BOOLEAN_OPERATION"]),ai=e=>Array.isArray(e.fills)&&e.fills.some(t=>t&&t.visible!==!1&&t.type),di=e=>e.cornerRadius===o.mixed?[e.topLeftRadius,e.topRightRadius,e.bottomLeftRadius,e.bottomRightRadius]:[e.cornerRadius],Rt=e=>he?!1:si.has(e.type)?!0:["RECTANGLE","FRAME"].includes(e.type)?ai(e)&&di(e).some(t=>typeof t=="number"&&t>0):!1,wt=(e,t=e.id)=>{var i;if(Rt(e)&&!xe.has(t)){if(((i=e.children)!=null?i:[]).length>0&&e.type!=="BOOLEAN_OPERATION"){h(e.id,"raster","container has children; skipped read-only raster to avoid document mutation");return}xe.add(t),le.push(t===e.id?e:{node:e,key:t})}},ci=["fills","strokes","strokeWeight","strokeTopWeight","strokeBottomWeight","strokeLeftWeight","strokeRightWeight","strokeAlign","strokeJoin","strokeCap","dashPattern","opacity","blendMode","effects","rotation","width","height","cornerRadius","cornerSmoothing","topLeftRadius","topRightRadius","bottomLeftRadius","bottomRightRadius","booleanOperation","arcData","pointCount","innerRadius","vectorPaths"],Nt=e=>{let t={width:e.width,height:e.height};for(let i of ci)try{i in e&&(t[i]=e[i]===o.mixed?"mixed":e[i])}catch(n){h(e.id,`look.${i}`,H(n)),t[i]="__throws__"}return JSON.stringify(t)},Ot=new WeakMap,li=(e,t)=>{var n;if(!e)return null;let i=Ot.get(e);if(!i){i=new Map;let u=c=>{var g;for(let l of(g=c.children)!=null?g:[])l!=null&&l.id&&i.set(l.id,l),u(l)};u(e),Ot.set(e,i)}return(n=i.get(t))!=null?n:null},fi=async(e,t)=>{if(he||!t)return;let i=async(n,u)=>{var c,g;for(let l of(c=n.children)!=null?c:[]){if(await Ge(),l.type==="INSTANCE"){let p=null;p=await j(l),p&&await i(l,p);continue}if(Rt(l)){if(((g=l.children)!=null?g:[]).length>0&&l.type!=="BOOLEAN_OPERATION")h(l.id,"raster","container has children; skipped read-only raster to avoid document mutation");else if(!xe.has(l.id)){let p=l.id.split(";").pop(),T=u?li(u,p):null;(!T||Nt(l)!==Nt(T))&&wt(l,l.id)}}l.type!=="BOOLEAN_OPERATION"&&Array.isArray(l.children)&&l.children.length&&await i(l,u)}};await i(e,t)},Me=(e,t)=>{if(!e||!e.type)return e;D.has(e.type)||h(t,"paints","unsupported paint type",e.type);let i={type:e.type};if(e.visible!==void 0&&(i.visible=e.visible),e.opacity!==void 0&&(i.opacity=e.opacity),e.blendMode!==void 0&&(i.blendMode=e.blendMode),e.type==="SOLID")return i.color=ze(e.color),i;if(e.type==="IMAGE"){let n=e.imageHash;return n&&(i.image={hash:n},R[n]=`images/${n}.png`),e.scaleMode&&(i.imageScaleMode=e.scaleMode),e.imageTransform&&(i.transform={m00:e.imageTransform[0][0],m01:e.imageTransform[0][1],m02:e.imageTransform[0][2],m10:e.imageTransform[1][0],m11:e.imageTransform[1][1],m12:e.imageTransform[1][2]}),i}return e.gradientStops&&(i.gradientStops=e.gradientStops.map(n=>({position:n.position,color:ze(n.color)}))),e.gradientTransform&&(i.gradientTransform={m00:e.gradientTransform[0][0],m01:e.gradientTransform[0][1],m02:e.gradientTransform[0][2],m10:e.gradientTransform[1][0],m11:e.gradientTransform[1][1],m12:e.gradientTransform[1][2]}),i},Ue=e=>e.map(t=>({path:t.data,windingRule:t.windingRule==="ODD"?"EVENODD":"NONZERO",...t.overrideID!==void 0?{overrideID:t.overrideID}:{}})),z=e=>e&&Number.isFinite(e.x)&&Number.isFinite(e.y)?{x:e.x,y:e.y}:null,Ct=e=>{if(!e||typeof e!="object")return null;if(e.mode==="position"&&z(e.position))return{mode:"position",position:z(e.position)};if(e.mode==="node-magnet"&&typeof e.endpointNodeId=="string"&&typeof e.magnet=="string")return{mode:"node-magnet",endpointNodeId:e.endpointNodeId,magnet:e.magnet};if(e.mode==="node-position"&&typeof e.endpointNodeId=="string"&&z(e.position))return{mode:"node-position",endpointNodeId:e.endpointNodeId,position:z(e.position)};if(typeof e.endpointNodeId=="string"&&e.endpointNodeId){if(z(e.position)&&(!e.magnet||e.magnet==="NONE"))return{mode:"node-position",endpointNodeId:e.endpointNodeId,position:z(e.position)};if(typeof e.magnet=="string")return{mode:"node-magnet",endpointNodeId:e.endpointNodeId,magnet:e.magnet};if(z(e.position))return{mode:"node-position",endpointNodeId:e.endpointNodeId,position:z(e.position)}}return z(e.position)?{mode:"position",position:z(e.position)}:null},Mt=e=>{if(!_.length||typeof(e==null?void 0:e.getSharedPluginDataKeys)!="function"||typeof(e==null?void 0:e.getSharedPluginData)!="function")return null;let t={};for(let i of _){let n;try{n=[...e.getSharedPluginDataKeys(i)].sort()}catch(c){h(e.id,`sharedPluginData.${i}`,H(c));continue}let u={};for(let c of n){let g;try{g=e.getSharedPluginData(i,c)}catch(l){h(e.id,`sharedPluginData.${i}`,H(l));continue}typeof g=="string"&&g!==""&&(u[c]=g)}Object.keys(u).length&&(t[i]=u)}return Object.keys(t).length?t:null},Pt=e=>{var c,g,l,p,T,N,E,K,P,Y;let t={},i=[];if(t.type=(c=I[e.type])!=null?c:e.type,I[e.type]||h(e.id,"type","unsupported node type",e.type),t.name=e.name,"relativeTransform"in e&&e.relativeTransform){let r=e.parent&&"absoluteTransform"in e.parent?e.parent.absoluteTransform:null,d=e.relativeTransform;if(r&&e.absoluteTransform){let F=Qt(r,e.absoluteTransform);F?d=F:h(e.id,"transform","singular parent matrix; used relativeTransform")}t.transform={m00:d[0][0],m01:d[0][1],m02:d[0][2],m10:d[1][0],m11:d[1][1],m12:d[1][2]}}e.width!==void 0&&e.height!==void 0&&(t.size={x:e.width,y:e.height}),e.opacity!==void 0&&(t.opacity=e.opacity),typeof e.blendMode=="string"&&(t.blendMode=e.blendMode),e.visible!==void 0&&(t.visible=e.visible),e.locked&&(t.locked=!0),Array.isArray(e.fills)?t.fillPaints=e.fills.map(r=>Me(r,e.id)).filter(Boolean):e.fills===o.mixed&&(i.push("fills"),e.type!=="TEXT"&&h(e.id,"fills","mixed fills outside TEXT")),Array.isArray(e.strokes)?t.strokePaints=e.strokes.map(r=>Me(r,e.id)).filter(Boolean):e.strokes===o.mixed&&(i.push("strokes"),h(e.id,"strokes","mixed strokes")),e.strokeWeight===o.mixed?(i.push("strokeWeight"),t.borderStrokeWeightsIndependent=!0,t.borderTopWeight=e.strokeTopWeight,t.borderBottomWeight=e.strokeBottomWeight,t.borderLeftWeight=e.strokeLeftWeight,t.borderRightWeight=e.strokeRightWeight):e.strokeWeight!==void 0&&(t.strokeWeight=e.strokeWeight),e.strokeAlign===o.mixed?i.push("strokeAlign"):typeof e.strokeAlign=="string"&&(t.strokeAlign=e.strokeAlign),e.strokeJoin===o.mixed?i.push("strokeJoin"):typeof e.strokeJoin=="string"&&(t.strokeJoin=e.strokeJoin),e.strokeCap===o.mixed?i.push("strokeCap"):typeof e.strokeCap=="string"&&(t.strokeCap=e.strokeCap),typeof e.strokeMiterLimit=="number"&&(t.strokeMiterAngle=e.strokeMiterLimit),Array.isArray(e.dashPattern)&&e.dashPattern.length&&(t.dashPattern=e.dashPattern),Array.isArray(e.effects)&&(t.effects=ri(e.effects,e.id)),e.cornerRadius===o.mixed?(i.push("cornerRadius"),t.rectangleCornerRadiiIndependent=!0):e.cornerRadius!==void 0&&(t.cornerRadius=e.cornerRadius),typeof e.cornerSmoothing=="number"&&e.cornerSmoothing>0&&(t.cornerSmoothing=e.cornerSmoothing);for(let[r,d]of[["topLeftRadius","rectangleTopLeftCornerRadius"],["topRightRadius","rectangleTopRightCornerRadius"],["bottomLeftRadius","rectangleBottomLeftCornerRadius"],["bottomRightRadius","rectangleBottomRightCornerRadius"]])e[r]!==void 0&&(t[d]=e[r]);if(e.constraints&&(t.horizontalConstraint=e.constraints.horizontal,t.verticalConstraint=e.constraints.vertical),"clipsContent"in e&&(t.frameMaskDisabled=e.clipsContent===!1),"isMask"in e&&(t.mask=e.isMask===!0,e.isMask&&e.maskType&&(t.maskType=e.maskType)),typeof e.layoutPositioning=="string"&&(t.layoutPositioning=e.layoutPositioning),typeof e.layoutGrow=="number"&&(t.layoutGrow=e.layoutGrow),typeof e.layoutAlign=="string"&&(t.layoutAlign=e.layoutAlign),typeof e.layoutSizingHorizontal=="string"&&(t.layoutSizingHorizontal=e.layoutSizingHorizontal),typeof e.layoutSizingVertical=="string"&&(t.layoutSizingVertical=e.layoutSizingVertical),typeof e.minWidth=="number"&&(t.minWidth=e.minWidth),typeof e.maxWidth=="number"&&(t.maxWidth=e.maxWidth),typeof e.minHeight=="number"&&(t.minHeight=e.minHeight),typeof e.maxHeight=="number"&&(t.maxHeight=e.maxHeight),typeof e.overflowDirection=="string"&&(t.overflowDirection=e.overflowDirection),"layoutMode"in e&&e.layoutMode&&(t.layoutMode=e.layoutMode,e.layoutMode!=="NONE")){t.stackMode=e.layoutMode,e.itemSpacing!==void 0&&(t.itemSpacing=e.itemSpacing,t.stackSpacing=e.itemSpacing),e.layoutWrap!==void 0&&(t.layoutWrap=e.layoutWrap),e.counterAxisSpacing!==void 0&&e.counterAxisSpacing!==null&&(t.counterAxisSpacing=e.counterAxisSpacing),typeof e.counterAxisAlignContent=="string"&&(t.counterAxisAlignContent=e.counterAxisAlignContent),typeof e.itemReverseZIndex=="boolean"&&(t.itemReverseZIndex=e.itemReverseZIndex),typeof e.strokesIncludedInLayout=="boolean"&&(t.strokesIncludedInLayout=e.strokesIncludedInLayout),e.primaryAxisAlignItems&&(t.primaryAxisAlignItems=e.primaryAxisAlignItems,t.stackPrimaryAlignItems=e.primaryAxisAlignItems),e.counterAxisAlignItems&&(t.counterAxisAlignItems=e.counterAxisAlignItems,t.stackCounterAlignItems=e.counterAxisAlignItems);let r={FIXED:"FIXED",AUTO:"RESIZE_TO_FIT_WITH_IMPLICIT_SIZE"};e.primaryAxisSizingMode&&(t.primaryAxisSizingMode=e.primaryAxisSizingMode,t.stackPrimarySizing=(g=r[e.primaryAxisSizingMode])!=null?g:e.primaryAxisSizingMode),e.counterAxisSizingMode&&(t.counterAxisSizingMode=e.counterAxisSizingMode,t.stackCounterSizing=(l=r[e.counterAxisSizingMode])!=null?l:e.counterAxisSizingMode),e.paddingLeft!==void 0&&(t.paddingLeft=e.paddingLeft,t.stackHorizontalPadding=e.paddingLeft),e.paddingTop!==void 0&&(t.paddingTop=e.paddingTop,t.stackVerticalPadding=e.paddingTop),e.paddingBottom!==void 0&&(t.paddingBottom=e.paddingBottom,t.stackPaddingBottom=e.paddingBottom),e.paddingRight!==void 0&&(t.paddingRight=e.paddingRight,t.stackPaddingRight=e.paddingRight),e.layoutMode==="GRID"&&(typeof e.gridColumnCount=="number"&&(t.gridColumnCount=e.gridColumnCount),typeof e.gridRowCount=="number"&&(t.gridRowCount=e.gridRowCount),typeof e.gridColumnGap=="number"&&(t.gridColumnGap=e.gridColumnGap),typeof e.gridRowGap=="number"&&(t.gridRowGap=e.gridRowGap))}typeof e.gridColumnAnchorIndex=="number"&&(t.gridColumnAnchorIndex=e.gridColumnAnchorIndex),typeof e.gridRowAnchorIndex=="number"&&(t.gridRowAnchorIndex=e.gridRowAnchorIndex),typeof e.gridColumnSpan=="number"&&(t.gridColumnSpan=e.gridColumnSpan),typeof e.gridRowSpan=="number"&&(t.gridRowSpan=e.gridRowSpan),Array.isArray(e.layoutGrids)&&e.layoutGrids.length>0&&(t.layoutGrids=e.layoutGrids),Array.isArray(e.guides)&&e.guides.length>0&&(t.guides=e.guides),Array.isArray(e.backgrounds)&&e.backgrounds.length>0&&(t.backgrounds=e.backgrounds.map(r=>Me(r,e.id)).filter(Boolean)),e.boundVariables&&Object.keys(e.boundVariables).length>0&&(t.boundVariables=e.boundVariables);for(let r of["fillStyleId","strokeStyleId","effectStyleId","textStyleId"])e[r]===o.mixed?(i.push(r),h(e.id,r,"mixed style id")):typeof e[r]=="string"&&e[r]&&(t[r]=e[r]);Array.isArray(e.reactions)&&e.reactions.length>0&&(t.reactions=e.reactions),Array.isArray(e.exportSettings)&&e.exportSettings.length>0&&(t.exportSettings=e.exportSettings),typeof e.description=="string"&&e.description.length>0&&(t.description=e.description);let n=typeof e.uniformScaleFactor=="number"?e.uniformScaleFactor:typeof e.scaleFactor=="number"?e.scaleFactor:void 0;if(n!==void 0&&(t.uniformScaleFactor=n),e.overrideStash!==void 0&&e.overrideStash!==null&&(t.overrideStash=e.overrideStash),e.detachedSymbolId!==void 0&&e.detachedSymbolId!==null&&(t.detachedSymbolId=e.detachedSymbolId),e.detachedInfo!==void 0&&e.detachedInfo!==null&&(t.detachedInfo=e.detachedInfo),typeof e.propsAreBubbled=="boolean"&&(t.propsAreBubbled=e.propsAreBubbled),Array.isArray(e.exposedInstances)&&e.exposedInstances.length>0&&(t.exposedInstanceIds=e.exposedInstances.map(r=>typeof r=="string"?r:r==null?void 0:r.id).filter(Boolean)),typeof e.nestedInstanceResizeEnabled=="boolean"&&(t.nestedInstanceResizeEnabled=e.nestedInstanceResizeEnabled),e.arcData&&(t.arcData=e.arcData),typeof e.pointCount=="number"&&(t.pointCount=e.pointCount),typeof e.innerRadius=="number"&&(t.innerRadius=e.innerRadius),e.type==="COMPONENT"||e.type==="COMPONENT_SET")try{e.componentPropertyDefinitions&&(t.componentPropertyDefinitions=e.componentPropertyDefinitions)}catch(r){h(e.id,"componentPropertyDefinitions",String(r&&r.message||r))}if(e.type!=="COMPONENT"&&e.type!=="COMPONENT_SET")try{e.componentPropertyReferences&&Object.keys(e.componentPropertyReferences).length>0&&(t.componentPropertyReferences=e.componentPropertyReferences)}catch(r){h(e.id,"componentPropertyReferences",String(r&&r.message||r))}if(e.type==="INSTANCE")try{e.componentProperties&&Object.keys(e.componentProperties).length>0&&(t.componentProperties=e.componentProperties)}catch(r){h(e.id,"componentProperties",String(r&&r.message||r))}if(e.type==="TEXT"){let r=(p=e.characters)!=null?p:"";t.textData={characters:r},typeof e.paragraphIndent=="number"&&(t.paragraphIndent=e.paragraphIndent),typeof e.paragraphSpacing=="number"&&(t.paragraphSpacing=e.paragraphSpacing),typeof e.textDecoration=="string"&&(t.textDecoration=e.textDecoration),typeof e.textTruncation=="string"&&e.textTruncation!=="DISABLED"&&(t.textTruncation=e.textTruncation),typeof e.maxLines=="number"&&(t.maxLines=e.maxLines),e.hyperlink&&e.hyperlink!==o.mixed&&(t.hyperlink=e.hyperlink),typeof e.leadingTrim=="string"&&(t.leadingTrim=e.leadingTrim),typeof e.listSpacing=="number"&&(t.listSpacing=e.listSpacing),e.listOptions&&e.listOptions!==o.mixed&&(t.listOptions=e.listOptions),typeof e.indentationLevel=="number"&&(t.indentationLevel=e.indentationLevel),e.openTypeFeatures&&e.openTypeFeatures!==o.mixed&&(t.openTypeFeatures=e.openTypeFeatures),typeof e.fontWeight=="number"&&(t.fontWeight=e.fontWeight);let d={fontName:f=>({family:f.family,style:f.style,...f.postscript?{postscript:f.postscript}:{}}),fontSize:f=>f,fontWeight:f=>f,letterSpacing:f=>kt(f,e.id,"letterSpacing"),lineHeight:f=>kt(f,e.id,"lineHeight"),textCase:f=>f,textDecoration:f=>f,hyperlink:f=>f,listOptions:f=>f,indentationLevel:f=>f,paragraphSpacing:f=>f,paragraphIndent:f=>f,openTypeFeatures:f=>f,textStyleId:f=>f,fillStyleId:f=>f,fills:f=>Array.isArray(f)?f.map(B=>Me(B,e.id)).filter(Boolean):void 0},F={fills:"fillPaints"},M=Object.keys(d).filter(f=>e[f]===o.mixed);for(let f of M)i.push(f);let x=[];if(M.length&&typeof e.getStyledTextSegments=="function")try{x=e.getStyledTextSegments(M)}catch(f){let B=M.filter(S=>S!=="paragraphSpacing"&&S!=="paragraphIndent");if(B.length>0)try{x=e.getStyledTextSegments(B)}catch(S){h(e.id,"styledTextSegments",H(S))}else h(e.id,"styledTextSegments",H(f))}let pe=new Set(["fills","textDecoration","hyperlink","listOptions","indentationLevel","paragraphSpacing","paragraphIndent","openTypeFeatures","textStyleId","fillStyleId","fontWeight"]);for(let[f,B]of Object.entries(d)){if(pe.has(f)&&!M.includes(f))continue;let S=M.includes(f)?(T=x[0])==null?void 0:T[f]:e[f];if(S!=null){let v=B(S);v!==void 0&&(t[(N=F[f])!=null?N:f]=v)}}x.length&&(t.styledTextSegments=x.map(f=>{let B={start:f.start,end:f.end};for(let S of M){if(f[S]===void 0||f[S]===null)continue;let v=d[S](f[S]);v!==void 0&&(B[S]=v)}for(let[S,v]of Object.entries(f))S==="start"||S==="end"||S==="characters"||S in B||v===void 0||v===null||(B[S]=d[S]?d[S](v):v);return B})),e.textAlignHorizontal&&(t.textAlignHorizontal=e.textAlignHorizontal),e.textAlignVertical&&(t.textAlignVertical=e.textAlignVertical),e.textAutoResize&&(t.textAutoResize=e.textAutoResize)}if(m&&e.type!=="PAGE"){let r=e.absoluteBoundingBox;if(r&&Number.isFinite(r.x)&&Number.isFinite(r.y)&&Number.isFinite(r.width)&&Number.isFinite(r.height)&&(t.absoluteBoundingBox={x:r.x,y:r.y,width:r.width,height:r.height}),"absoluteTransform"in e&&Array.isArray(e.absoluteTransform)&&e.absoluteTransform.length>=2){let d=e.absoluteTransform;Array.isArray(d[0])&&Array.isArray(d[1])&&(t.absoluteTransform=[d[0][0],d[0][1],d[0][2],d[1][0],d[1][1],d[1][2]])}}if("annotations"in e&&Array.isArray(e.annotations)&&e.annotations.length>0&&(t.annotations=e.annotations.map(r=>({label:typeof(r==null?void 0:r.label)=="string"?r.label:null,labelMarkdown:typeof(r==null?void 0:r.labelMarkdown)=="string"?r.labelMarkdown:null,categoryId:typeof(r==null?void 0:r.categoryId)=="string"?r.categoryId:null}))),typeof e.overlayPositionType=="string"&&e.overlayPositionType&&(t.overlayPositionType=e.overlayPositionType),e.overlayBackground&&typeof e.overlayBackground=="object"&&(t.overlayBackground=e.overlayBackground),typeof e.overlayBackgroundInteraction=="string"&&e.overlayBackgroundInteraction&&(t.overlayBackgroundInteraction=e.overlayBackgroundInteraction),e.type==="CONNECTOR"){let r=Ct(e.connectorStart);r&&(t.connectorStart=r);let d=Ct(e.connectorEnd);d&&(t.connectorEnd=d),typeof e.connectorLineType=="string"&&(t.connectorLineType=e.connectorLineType),typeof e.connectorStartStrokeCap=="string"&&(t.connectorStartStrokeCap=e.connectorStartStrokeCap),typeof e.connectorEndStrokeCap=="string"&&(t.connectorEndStrokeCap=e.connectorEndStrokeCap),e.text&&typeof e.text.characters=="string"&&(t.textData={characters:e.text.characters},typeof e.text.fontSize=="number"&&Number.isFinite(e.text.fontSize)&&(t.fontSize=e.text.fontSize),e.text.fontName&&typeof e.text.fontName=="object"&&typeof e.text.fontName.family=="string"&&(t.fontName={family:e.text.fontName.family,style:(E=e.text.fontName.style)!=null?E:"Regular"}));try{let F=(Y=(P=(K=o.__sceneGraph)==null?void 0:K.get)==null?void 0:P.call(K,e.id))==null?void 0:Y.connectorControlPoints;if(Array.isArray(F)){let M=F.filter(x=>z(x==null?void 0:x.position)&&z(x==null?void 0:x.axis)).map(x=>({position:z(x.position),axis:z(x.axis)}));t.connectorControlPoints=M}}catch(F){h(e.id,"connectorControlPoints",H(F))}}let u=Mt(e);if(u&&(t.sharedPluginData=u),e.type==="VECTOR"||e.type==="BOOLEAN_OPERATION"){let r;try{r=e.vectorPaths}catch(d){h(e.id,"vectorPaths",String(d&&d.message||d))}if(Array.isArray(r)&&r.length>0&&(t.fillGeometry=Ue(r)),e.type==="VECTOR")try{e.vectorNetwork&&Array.isArray(e.vectorNetwork.vertices)&&(t.vectorNetwork=e.vectorNetwork)}catch(d){h(e.id,"vectorNetwork",String(d&&d.message||d))}e.type==="BOOLEAN_OPERATION"&&e.booleanOperation&&(t.booleanOperation=e.booleanOperation,w.has(e.booleanOperation)||h(e.id,"booleanOperation","unsupported booleanOperation",e.booleanOperation))}if(!t.fillGeometry)try{Array.isArray(e.fillGeometry)&&e.fillGeometry.length>0&&(t.fillGeometry=Ue(e.fillGeometry))}catch(r){h(e.id,"fillGeometry",String(r&&r.message||r))}try{Array.isArray(e.strokeGeometry)&&e.strokeGeometry.length>0&&(t.strokeGeometry=Ue(e.strokeGeometry))}catch(r){h(e.id,"strokeGeometry",String(r&&r.message||r))}for(let r of se)try{let d=e[r];d!=null&&d!==!1&&d!==""&&(!Array.isArray(d)||d.length>0)&&h(e.id,r,"unhandled Figma property",d)}catch(d){h(e.id,r,String(d&&d.message||d))}for(let r of Object.keys(e))if(!G.has(r))try{let d=e[r];if(typeof d=="function"||d===void 0||d===null||d===!1||d===""||Array.isArray(d)&&d.length===0)continue;h(e.id,r,"unhandled node key",typeof d=="object"?"[object]":d)}catch(d){h(e.id,r,String(d&&d.message||d))}return i.length&&(t.mixedFields=[...new Set(i)]),t},je=typeof s.snapshotNode=="function"?s.snapshotNode:null,ee=null,vt=e=>{if(!je)return Pt(e);let t=ee==null?void 0:ee.get(e);if(t){for(let u of t.diagnostics)fe.push(u);return t.fields}let i=fe.length,n=Pt(je(e));return ee&&ee.set(e,{fields:n,diagnostics:fe.slice(i)}),n},ui={fills:["fillPaints","mixedFields"],strokes:["strokePaints","mixedFields"],backgrounds:["backgrounds"],strokeWeight:["strokeWeight","borderStrokeWeightsIndependent","borderTopWeight","borderBottomWeight","borderLeftWeight","borderRightWeight"],strokeTopWeight:["borderStrokeWeightsIndependent","borderTopWeight"],stokeTopWeight:["borderStrokeWeightsIndependent","borderTopWeight"],strokeBottomWeight:["borderStrokeWeightsIndependent","borderBottomWeight"],strokeLeftWeight:["borderStrokeWeightsIndependent","borderLeftWeight"],strokeRightWeight:["borderStrokeWeightsIndependent","borderRightWeight"],strokeMiterLimit:["strokeMiterAngle"],cornerRadius:["cornerRadius","rectangleCornerRadiiIndependent","rectangleTopLeftCornerRadius","rectangleTopRightCornerRadius","rectangleBottomLeftCornerRadius","rectangleBottomRightCornerRadius"],topLeftRadius:["rectangleCornerRadiiIndependent","rectangleTopLeftCornerRadius"],topRightRadius:["rectangleCornerRadiiIndependent","rectangleTopRightCornerRadius"],bottomLeftRadius:["rectangleCornerRadiiIndependent","rectangleBottomLeftCornerRadius"],bottomRightRadius:["rectangleCornerRadiiIndependent","rectangleBottomRightCornerRadius"],width:["size"],height:["size"],x:["transform"],y:["transform"],rotation:["transform"],relativeTransform:["transform"],constraints:["horizontalConstraint","verticalConstraint"],clipsContent:["frameMaskDisabled"],isMask:["mask","maskType"],characters:["textData","styledTextSegments"],textData:["textData","styledTextSegments"],styledTextSegments:["styledTextSegments","textData"],openTypeFeatures:["openTypeFeatures","styledTextSegments"],listOptions:["listOptions","styledTextSegments"],indentationLevel:["indentationLevel","styledTextSegments"],vectorPaths:["fillGeometry"],vectorNetwork:["vectorNetwork","fillGeometry"],fillGeometry:["fillGeometry"],strokeGeometry:["strokeGeometry"],layoutMode:["layoutMode","stackMode"],itemSpacing:["itemSpacing","stackSpacing"],primaryAxisAlignItems:["primaryAxisAlignItems","stackPrimaryAlignItems"],counterAxisAlignItems:["counterAxisAlignItems","stackCounterAlignItems"],primaryAxisSizingMode:["primaryAxisSizingMode","stackPrimarySizing"],counterAxisSizingMode:["counterAxisSizingMode","stackCounterSizing"],paddingLeft:["paddingLeft","stackHorizontalPadding"],paddingTop:["paddingTop","stackVerticalPadding"],paddingRight:["paddingRight","stackPaddingRight"],paddingBottom:["paddingBottom","stackPaddingBottom"],fillStyleId:["fillStyleId","mixedFields"],strokeStyleId:["strokeStyleId","mixedFields"],effectStyleId:["effectStyleId","mixedFields"],textStyleId:["textStyleId","mixedFields"]},Dt=(e,t)=>{var u,c;if(!e||!t)return!1;let i=(u=e.children)!=null?u:[],n=(c=t.children)!=null?c:[];if(i.length!==n.length)return!0;for(let g=0;g<i.length;g+=1)if(i[g].type!=="INSTANCE"&&Dt(i[g],n[g]))return!0;return!1},_t=(e,t)=>{var c,g;if(e.type==="SLOT")return;let i=(c=e.children)!=null?c:[],n=(g=t.children)!=null?g:[];i.length!==n.length&&h(t.id,"overrideKey","instance and master differ in child count",{master:i.length,instance:n.length});let u=Math.min(i.length,n.length);for(let l=0;l<u;l+=1){let p=i[l],T=n[l].id.split(";").pop();!p.overrideKey&&T!==p.id&&(p.overrideKey=Oe(T)),p.type!=="INSTANCE"&&_t(p,n[l])}},Lt=async(e,t)=>{var i,n;if(!L.has(e.id)){let u=await ue(e,!0);L.set(e.id,u),V.set(e.id,e)}if(t&&!oe.has(e.id)){let u=L.get(e.id);_t(u,t),((i=u.children)!=null?i:[]).length===((n=t.children)!=null?n:[]).length&&oe.add(e.id)}},pi=async(e,t)=>{var E,K,P,Y;let i=Array.isArray(e.overrides),n=new Map;for(let{id:r,overriddenFields:d}of(E=e.overrides)!=null?E:[]){let F=Array.isArray(d)?d:[];F.some(M=>M==="vectorNetwork"||M==="vectorPaths")&&h(r,"overrides","vector geometry override captured without full network diff"),n.set(r,F)}let u=t?L.get(t.id):null,c=new Map,g=r=>{var d;if(r){r.id&&c.set(r.id,r),r.overrideKey&&c.set(`${r.overrideKey.sessionID}:${r.overrideKey.localID}`,r);for(let F of(d=r.children)!=null?d:[])g(F)}};g(u);let l=[],p=[],T=!1,N=e.id.split(";").length;for(let r of e.findAll(()=>!0)){await Ge(),r.type==="SLOT"&&(T=!0);let d=null;r.type==="INSTANCE"&&(d=await j(r),d?(await Lt(d,r),g(L.get(d.id))):h(r.id,"mainComponent","nested instance has no main component"));let F=r.id.split(";").pop(),M=c.get(F),x=i&&(K=n.get(r.id))!=null?K:null,pe=!!(r.type==="INSTANCE"&&d&&(x!=null&&x.includes("mainComponent")||x!=null&&x.includes("overriddenSymbolID")||M!=null&&M.componentId&&M.componentId!==d.id)),f={guids:r.id.split(";").slice(N).map(Oe)},B=vt(r),S={guidPath:f};if(i){if(x!=null&&x.length||pe){for(let W of x!=null?x:[])if(!(W==="mainComponent"||W==="overriddenSymbolID"))for(let te of(P=ui[W])!=null?P:[W])B[te]!==void 0&&(S[te]=B[te]);pe&&(S.overriddenSymbolID=Oe(d.id)),Object.keys(S).length>1&&l.push(S)}let v=pe&&d&&(Y=L.get(d.id))!=null?Y:M;if(v&&f.guids.length){let W={guidPath:f};for(let[te,De]of Object.entries(B))te==="fillGeometry"&&(!Array.isArray(De)||!De.length)||Object.prototype.hasOwnProperty.call(S,te)||JSON.stringify(De)!==X(v,te)&&(W[te]=De);Object.keys(W).length>1&&p.push(W)}}else{if(M)for(let[v,W]of Object.entries(B))v==="fillGeometry"&&(!Array.isArray(W)||!W.length)||JSON.stringify(W)!==X(M,v)&&(S[v]=W);else for(let[v,W]of Object.entries(B))v==="fillGeometry"&&(!Array.isArray(W)||!W.length)||(S[v]=W);pe&&(S.overriddenSymbolID=Oe(d.id)),Object.keys(S).length>1&&l.push(S)}}return{ov:l,derived:p,hasSlot:T}},gi=async(e,t,i)=>{var u,c,g;if(e.type==="COMPONENT"&&L.has(e.id))return t||Q.add(e.id),L.get(e.id);let n={id:e.id,...vt(e)};if(t||Q.add(e.id),e.type==="COMPONENT"&&(e.key&&(n.componentKey=e.key),((u=e.parent)==null?void 0:u.type)==="COMPONENT_SET"&&re.set(e.id,{id:e.parent.id,name:e.parent.name,key:e.parent.key}),L.set(e.id,n),V.set(e.id,e)),e.type==="COMPONENT_SET"&&e.key&&(n.componentKey=e.key),e.type==="INSTANCE"){Array.isArray(e.overrides)&&e.overrides.length>0&&(n.overrides=e.overrides.map(({id:P,overriddenFields:Y})=>({id:P,overriddenFields:[...Y!=null?Y:[]]})));let l=null;if(l=await j(e),C){l?n.componentId=l.id:fe.some(P=>P.id===e.id&&P.member==="mainComponent")||(n.componentExternal=!0,h(e.id,"mainComponent","instance has no main component")),n._childrenExpanded=!0,n.children=[];for(let P of(c=e.children)!=null?c:[])n.children.push(await ue(P,t,!0));return n}if(!l){if(n.componentExternal=!0,h(e.id,"mainComponent","instance has no main component"),Array.isArray(e.children)&&e.children.length){n.children=[];for(let P of e.children)n.children.push(await ue(P,t,i))}return n}n.componentId=l.id,await Lt(l,e);let{ov:p,derived:T,hasSlot:N}=await pi(e,l),E={};if(p.length&&(E.symbolOverrides=p),typeof n.uniformScaleFactor=="number"&&(E.uniformScaleFactor=n.uniformScaleFactor),Object.keys(E).length&&(n.symbolData=E),T.length&&(n.derivedSymbolData=T),i||N||Dt(L.get(l.id),e)){n._childrenExpanded=!0,n.children=[];for(let P of(g=e.children)!=null?g:[])n.children.push(await ue(P,t,!0))}else await fi(e,l);return n}if(wt(e),Array.isArray(e.children)&&e.children.length){n.children=[];for(let l of e.children)n.children.push(await ue(l,t,i))}return n},ue=async(e,t,i=!1)=>{let n=je&&!ee&&e.type==="INSTANCE";n&&(ee=new WeakMap);let u;try{u=await gi(e,t,i)}finally{n&&(ee=null)}return He+=1,t||(ae+=1),Ae(),await Ge(),u},Ee=[],Ve=[];Z();let Xe=4,yi=560,hi=280,mi=(async()=>{var g,l;if(!ct)return;let e=[],t=new Set,i=(g=o.currentPage)==null?void 0:g.id,n=i?[...a.filter(p=>p.id===i),...a.filter(p=>p.id!==i)]:a;for(let p of n){for(let T of Et((l=p.roots)!=null?l:[]))if(T&&T.id&&!t.has(T.id)&&T.visible!==!1&&typeof T.exportAsync=="function"&&Number.isFinite(T.width)&&Number.isFinite(T.height)&&T.width>0&&T.height>0&&(t.add(T.id),e.push(T),e.length>=Xe))break;if(e.length>=Xe)break}if(!e.length)return;let u=e.length===1?yi:hi,c=await Re(e,Xe,async(p,T)=>{Z();try{let N=Math.max(1,Math.min(u,Math.round(p.width*2))),E=await p.exportAsync({format:"PNG",constraint:{type:"WIDTH",value:N}});return{b64:o.base64Encode(E),w:p.width,h:p.height,i:T}}catch(N){if(N&&N.cancelled)throw N;return h(p.id,"snapshot",H(N)),null}});for(let p of c)p&&(Z(),ct(p.b64,p.w,p.h,{index:p.i,total:e.length}))})().catch(e=>{(!e||!e.cancelled)&&h("snapshots","snapshot",H(e))});Ne("scan",0);for(let e=0;e<a.length;e+=1){let t=a[e],i=Et(t.roots),n=[];for(let c of i)n.push(await ue(c,!1));let u=t.page?Mt(t.page):null;Ve.push({id:t.id,type:"CANVAS",name:t.name,...u?{sharedPluginData:u}:{},children:n}),Ee.push(...i)}await mi;let Ye=A?0:Object.keys(R).length,Pe=le.length,Je=new Set(Ee.map(e=>e.id)),Ze=new Set;if(y){for(let e of V.keys())Je.has(e)||Ze.add(e);for(let e of Ee)typeof e.exportAsync=="function"&&Ze.add(e.id)}let qe=Ze.size;Se=0,ut=.2*Ye+Pe+qe;let Qe=new Map,Ii=12*1024*1024,et=!1,Bt=async e=>{try{return{bytes:await e.n.exportAsync({format:"PNG",constraint:{type:"WIDTH",value:Math.max(1,Math.min(e.cap,Math.round(e.n.width)))}})}}catch(t){return{error:t}}};if(y&&s.prefetchPreviews===!0&&Pe>0){let e=0,t=[];for(let[i,n]of V)Je.has(i)||t.push({id:i,n,cap:480});Re(t,4,async i=>{var c,g;if(et||e>=Ii||Ie!=null&&Ie())return;let n=Bt(i);Qe.set(i.id,n);let u=await n;e+=(g=(c=u.bytes)==null?void 0:c.length)!=null?g:0}).catch(()=>{et=!0})}if(Ye>0&&Ne("images",Ye),!A){let t=Object.keys(R),i=()=>{Se+=.2,ae+=1,Ae()};for(let n=0;n<t.length;n+=8){Z();let u=await Re(t.slice(n,n+8),8,async c=>{let g=o.getImageByHash(c);if(!g)return h(c,"image.bytes","getImageByHash returned null"),delete R[c],i(),null;let l;try{l=await g.getBytesAsync()}catch(N){return h(c,"image.bytes",String(N&&N.message||N)),delete R[c],i(),null}let p=`images/${c}${ei(l)}`;R[c]=p;let T=o.base64Encode(l);return i(),{path:p,b64:T}});for(let c of u)c&&Ke(c.path,c.b64)}}let Wt={};Pe>0&&Ne("rasters",Pe);let tt=4;for(let e=0;e<le.length;e+=tt){Z();let t=await Re(le.slice(e,e+tt),tt,async i=>{var N,E,K;let n=(N=i.node)!=null?N:i,u=(E=i.key)!=null?E:n.id,c=(K=n.name)!=null?K:"",g=()=>{Se+=1,ae+=1,Ae(c)},l;try{l=await n.exportAsync({format:"PNG",constraint:{type:"SCALE",value:2}})}catch(P){return h(u,"raster",String(P&&P.message||P)),g(),null}let p=`rasters/${u.replace(/[:;]/g,"-")}.png`,T=o.base64Encode(l);return g(),{p,b64:T,key:u}});for(let i of t)i&&(Ke(i.p,i.b64),Wt[i.key]=i.p)}et=!0;let Gt={};if(y){let e=new Set;qe>0&&Ne("previews",qe);let t=[];for(let[n,u]of V)Je.has(n)||e.has(n)||(e.add(n),t.push({id:n,n:u,cap:480}));for(let n of Ee)e.has(n.id)||typeof n.exportAsync!="function"||(e.add(n.id),t.push({id:n.id,n,cap:1920}));let i=4;for(let n=0;n<t.length;n+=i){Z();let u=await Re(t.slice(n,n+i),i,async c=>{var N;let g=()=>{var E;Se+=1,ae+=1,Ae((E=c.n.name)!=null?E:"")},l;try{let E=await((N=Qe.get(c.id))!=null?N:Bt(c));if(Qe.delete(c.id),"error"in E)throw E.error;l=E.bytes}catch(E){return h(c.id,"preview",String(E&&E.message||E)),g(),null}let p=`previews/${c.id.replace(/[:;]/g,"-")}.png`,T=o.base64Encode(l);return g(),{path:p,b64:T,id:c.id}});for(let c of u)c&&(Ke(c.path,c.b64),Gt[c.id]=c.path)}}let Ti=[...L.values()].filter(e=>!Q.has(e.id)),ve=[],it=new Map;for(let e of Ti){let t=re.get(e.id);if(!t){ve.push(e);continue}if(!it.has(t.id)){let i={id:t.id,type:"COMPONENT_SET",name:t.name,...t.key?{componentKey:t.key}:{},children:[]};it.set(t.id,i),ve.push(i)}it.get(t.id).children.push(e)}return ve.length&&Ve.push({id:"0:dependencies",type:"CANVAS",name:"Internal Only Canvas",internalOnly:!0,children:ve}),{children:Ve,images:R,rasters:Wt,previews:Gt,imageFiles:q,unsupported:fe,masterIds:[...L.keys()],selection:Ee.map(e=>e.id)}},ht=(a,y)=>{var R;pt();let k=Date.now()-Jt,j=Object.entries(we).map(([q,L])=>`${q} ${(L/1e3).toFixed(1)}s`);try{console.log(`[roundtrip] export timing: ${j.join(" \xB7 ")} \xB7 total ${(k/1e3).toFixed(1)}s \xB7 ${He} nodes scanned`)}catch(q){}return{name:`${J!=null?J:"Document"} (plugin export)`,document:{id:"0:0",type:"DOCUMENT",name:J!=null?J:"Document",children:a.children},images:a.images,...Object.keys(a.rasters).length?{rasters:a.rasters}:{},...(R=a.unsupported)!=null&&R.length?{unsupported:a.unsupported}:{},_origin:{kind:"plugin",fileKey:U,fileKeySource:st,capturedAt:new Date().toISOString(),timing:{phases:we,totalMs:k,scanNodes:He},...Object.keys($).length?{metaErrors:$}:{},editorType:me,rootName:J,scope:y.scope,selection:a.selection,masters:a.masterIds,previews:a.previews,...y.pages?{pages:y.pages}:{}},...a.imageFiles.length?{_imageFiles:a.imageFiles}:{}}};if(!U&&typeof b.fileKey=="string"&&b.fileKey&&(U=b.fileKey,st="link"),b.scope==="document"){let a=typeof o.loadAllPagesAsync=="function";a&&await o.loadAllPagesAsync();let y=[...o.root.children],k=[];for(let R of y)!a&&R!==o.currentPage&&typeof R.loadAsync=="function"&&await R.loadAsync(),k.push({id:R.id,name:R.name,page:R,roots:[...R.children]});let j=await yt(k,!1);return ht(j,{scope:"document",pages:k.map(R=>({id:R.id,name:R.name}))})}let ti=(bt=b.nodeIds)!=null?bt:b.nodeId?[b.nodeId]:[],$e=[];for(let a of ti){let y=await o.getNodeByIdAsync(a);if(!y)throw new Error(`export-doc: nodeId ${a} not found`);$e.push(y)}let Ce=[...o.currentPage.selection],de,ce;if($e.length)de=$e,ce="nodeIds";else if(b.scope==="selection"){if(!Ce.length)throw new Error("export-doc: scope is selection but nothing is selected");de=Ce,ce="selection"}else b.scope==="page"?(de=[],ce="page"):(de=Ce,ce=Ce.length?"selection":"page");let ii=de.length?de:[...o.currentPage.children],ni={id:o.currentPage.id,name:o.currentPage.name,page:o.currentPage,roots:ii},oi=await yt([ni],ce!=="page");return ht(oi,{scope:ce})}function Ut(o){if(typeof Proxy!="function")return o;let s=Object.create(null);return new Proxy(o,{get(I,w){if(w in s)return s[w];if(w==="constrainProportions")try{if(I.targetAspectRatio===null)return!1}catch(D){}let O=I[w];if(typeof O=="function"){let D=Object.getOwnPropertyDescriptor(I,w);return D&&D.configurable===!1&&D.writable===!1?O:O.bind(I)}return s[w]=O,O}})}function jt(o){let s=0,I=new Map,w=D=>{let G=I.get(D);G&&(I.delete(D),clearTimeout(G.timer),G.resolve())};return{resume:w,yieldToHost:()=>new Promise(D=>{let G=++s,se=setTimeout(()=>w(G),0);I.set(G,{timer:se,resolve:D});try{o({type:"scan-tick",tick:G})}catch(H){}})}}var Xt=500,Ni=8e3,Oi=60,Ci=16;figma.showUI(`<!doctype html>
<meta charset="utf-8">
<style>
  :root {
    --bg: var(--figma-color-bg, #19191b);
    --well: linear-gradient(155deg, rgba(0, 0, 0, .36) 0%, rgba(0, 0, 0, .18) 60%, rgba(255, 255, 255, .025) 100%);
    --well-shadow: inset 0 1px 2px rgba(0, 0, 0, .35), inset 0 0 0 1px rgba(255, 255, 255, .07), 0 1px 0 rgba(255, 255, 255, .04);
    --surface: rgba(255, 255, 255, .045);
    --surface-hover: rgba(255, 255, 255, .085);
    --surface-active: rgba(255, 255, 255, .13);
    --line-soft: rgba(255, 255, 255, .09);
    --line-mid: rgba(255, 255, 255, .16);
    --ink: var(--figma-color-text, rgba(255, 255, 255, .85));
    --ink-2: var(--figma-color-text-secondary, rgba(255, 255, 255, .55));
    --ink-3: var(--figma-color-text-tertiary, rgba(255, 255, 255, .28));
    --btn-bg: #ededf0;
    --btn-hover: #ffffff;
    --btn-fg: #111113;
    --btn-shadow: inset 0 1px 0 rgba(255, 255, 255, .85), 0 1px 2px rgba(0, 0, 0, .32);
    --sec-bg: rgba(255, 255, 255, .06);
    --sec-hover: rgba(255, 255, 255, .12);
    --sec-shadow: inset 0 1px 0 rgba(255, 255, 255, .08), inset 0 0 0 1px rgba(255, 255, 255, .08);
    --ok-fg: #30d158;
    --err-bg: rgba(255, 69, 58, .12);
    --err-hover: rgba(255, 69, 58, .22);
    --err-line: rgba(255, 69, 58, .28);
    --err-fg: #ff6961;
    --focus-ring: rgba(255, 255, 255, .45);
    --tip-bg: rgba(38, 38, 40, .92);
    --tip-fg: rgba(255, 255, 255, .92);
    --tip-line: rgba(255, 255, 255, .12);
    --tip-kbd-bg: rgba(255, 255, 255, .14);
    --kbd-bg: rgba(38, 38, 40, .94);
    --kbd-fg: rgba(255, 255, 255, .90);
    --kbd-line: rgba(255, 255, 255, .18);

    /* Unified micro-interaction transition timing (120ms = ~7 frames @ 60Hz). */
    --fast: 120ms;
    --font-native: 12px/16px -apple-system, BlinkMacSystemFont, "SF Pro Text", Inter, "Segoe UI", system-ui, sans-serif;
  }

  html.figma-light {
    --well: linear-gradient(155deg, rgba(0, 0, 0, .055) 0%, rgba(0, 0, 0, .025) 60%, rgba(255, 255, 255, .55) 100%);
    --well-shadow: inset 0 1px 2px rgba(0, 0, 0, .06), inset 0 0 0 1px rgba(0, 0, 0, .08);
    --surface: rgba(0, 0, 0, .035);
    --surface-hover: rgba(0, 0, 0, .065);
    --surface-active: rgba(0, 0, 0, .10);
    --line-soft: rgba(0, 0, 0, .08);
    --line-mid: rgba(0, 0, 0, .15);
    --ink: var(--figma-color-text, rgba(0, 0, 0, .85));
    --ink-2: var(--figma-color-text-secondary, rgba(0, 0, 0, .50));
    --ink-3: var(--figma-color-text-tertiary, rgba(0, 0, 0, .28));
    --btn-bg: #141416;
    --btn-hover: #000000;
    --btn-fg: #fafafa;
    --btn-shadow: inset 0 1px 0 rgba(255, 255, 255, .14), 0 1px 2px rgba(0, 0, 0, .18);
    --sec-bg: rgba(0, 0, 0, .04);
    --sec-hover: rgba(0, 0, 0, .08);
    --sec-shadow: inset 0 0 0 1px rgba(0, 0, 0, .09);
    --ok-fg: #248a3d;
    --err-bg: rgba(215, 0, 21, .07);
    --err-hover: rgba(215, 0, 21, .14);
    --err-line: rgba(215, 0, 21, .22);
    --err-fg: #d70015;
    --focus-ring: rgba(13, 13, 13, .35);
    --tip-bg: rgba(248, 248, 250, .92);
    --tip-fg: rgba(0, 0, 0, .85);
    --tip-line: rgba(0, 0, 0, .10);
    --tip-kbd-bg: rgba(0, 0, 0, .08);
    --kbd-bg: rgba(255, 255, 255, .95);
    --kbd-fg: rgba(0, 0, 0, .82);
    --kbd-line: rgba(0, 0, 0, .16);
  }

  * { box-sizing: border-box; }
  [hidden] { display: none !important; }
  html, body {
    margin: 0;
    height: 100%;
    overflow: hidden;
    background: var(--bg);
  }

  body {
    font: var(--font-native);
    letter-spacing: -0.01em;
    color: var(--ink);
    -webkit-font-smoothing: antialiased;
    user-select: none;
    font-variant-numeric: tabular-nums;
  }

  #app {
    display: flex;
    flex-direction: column;
    height: 100%;
    padding: var(--pad-x);
  }

  button {
    font: inherit;
    color: inherit;
    background: none;
    border: 0;
    padding: 0;
    cursor: pointer;
  }

  /* Single button spec across the entire plugin UI: 28x28px circle */
  .btn {
    position: relative;
    width: var(--btn);
    height: var(--btn);
    border-radius: 999px;
    flex: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    transition: background-color var(--fast) ease, color var(--fast) ease, transform var(--fast) ease, opacity var(--fast) ease;
  }
  .kbd-badge {
    position: absolute;
    right: -2px;
    bottom: -4px;
    z-index: 5;
    pointer-events: none;
    padding: 0 3.5px;
    height: 14px;
    border-radius: var(--r-keycap);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font: 600 9px/14px inherit;
    letter-spacing: 0;
    background: var(--kbd-bg);
    color: var(--kbd-fg);
    box-shadow: 0 1px 3px rgba(0, 0, 0, .28), inset 0 0 0 1px var(--kbd-line);
    opacity: 0;
    transform: scale(.86);
    transition: opacity var(--fast) ease, transform var(--fast) ease;
  }
  #app.show-keys .btn:not(:disabled) .kbd-badge {
    opacity: 1;
    transform: scale(1);
  }
  .btn:disabled .kbd-badge {
    opacity: 0 !important;
  }
  .btn:active:not(:disabled) { transform: scale(.90); }
  .btn:disabled { opacity: .35; cursor: default; transform: none; }
  .btn:focus-visible {
    outline: 1.5px solid var(--focus-ring);
    outline-offset: 2px;
  }

  .btn-primary {
    background: var(--btn-bg);
    color: var(--btn-fg);
    box-shadow: var(--btn-shadow);
  }
  .btn-primary:hover:not(:disabled) { background: var(--btn-hover); }

  .btn-sec {
    background: var(--sec-bg);
    color: var(--ink);
    box-shadow: var(--sec-shadow);
  }
  .btn-sec:hover:not(:disabled) { background: var(--sec-hover); }

  .btn-ghost {
    background: transparent;
    color: var(--ink-2);
  }
  .btn-ghost:hover:not(:disabled) {
    background: var(--surface-active);
    color: var(--ink);
  }

  .btn-err {
    background: transparent;
    color: inherit;
    opacity: .76;
  }
  .btn-err:hover:not(:disabled) {
    background: var(--err-hover);
    opacity: 1;
  }

  .qrow:focus-visible {
    outline: 1.5px solid var(--focus-ring);
    outline-offset: -1.5px;
  }

  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
    white-space: nowrap;
    border: 0;
  }

  .body-acc {
    position: relative;
    flex: none;
    height: 0;
    overflow: hidden;
  }
  .acc-layer {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    visibility: hidden;
    pointer-events: none;
  }

  .queue-well {
    position: relative;
    display: flex;
    flex-direction: column;
    flex: 1 1 auto;
    min-height: 0;
    max-height: calc(100% - var(--gap));
    border-radius: var(--r-outer);
    padding: var(--well-pad);
    margin-bottom: var(--gap);
    overflow: hidden;
    background: var(--surface);
    box-shadow: inset 0 0 0 1px var(--line-soft);
  }

  .list-scroll {
    position: relative;
    flex: 1 1 auto;
    min-height: 0;
    max-height: var(--list-max-h);
    overflow-y: hidden;
    overscroll-behavior: contain;
    scrollbar-width: none;
  }
  .list-scroll.is-scrollable {
    overflow-y: auto;
  }
  .list-scroll::-webkit-scrollbar {
    display: none;
  }
  .scroll-thumb {
    position: absolute;
    top: var(--well-pad);
    right: 2px;
    width: 3px;
    height: 0;
    border-radius: 999px;
    background: var(--line-mid);
    opacity: 0;
    pointer-events: none;
    transition: opacity var(--fast) ease;
  }
  .queue-well.has-scroll:hover .scroll-thumb,
  .queue-well.has-scroll.is-scrolling .scroll-thumb {
    opacity: 1;
  }
  .list-scroll.top-more {
    -webkit-mask-image: linear-gradient(to bottom, transparent 0%, #000 var(--half-row));
  }
  .list-scroll.bot-more {
    -webkit-mask-image: linear-gradient(to bottom, #000 calc(100% - var(--half-row)), transparent 100%);
  }
  .list-scroll.top-more.bot-more {
    -webkit-mask-image: linear-gradient(to bottom, transparent 0%, #000 var(--half-row), #000 calc(100% - var(--half-row)), transparent 100%);
  }

  .qrow {
    position: relative;
    display: flex;
    align-items: center;
    gap: var(--gap);
    height: var(--row);
    border-radius: var(--r-inner);
    padding: 0 var(--gap);
    cursor: pointer;
    transition: background-color var(--fast) ease;
  }
  .qrow:hover,
  .qrow:focus-within {
    background: var(--surface-hover);
  }
  .qrow.is-dup {
    background: var(--surface-active);
    box-shadow: inset 0 0 0 1px var(--line-mid);
  }
  .qrow .nm {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--ink);
  }
  .qrow .pgn {
    display: none;
    flex: 0 1 32%;
    min-width: 24px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--ink-3);
    font-size: 11px;
    text-align: right;
    transition: opacity var(--fast) ease;
  }
  .list-scroll.multi-page .qrow .pgn {
    display: block;
  }
  .qrow .x {
    position: absolute;
    right: var(--row-inset);
    top: var(--row-inset);
    opacity: 0;
    pointer-events: none;
  }
  .qrow:hover .x,
  .qrow:focus-within .x {
    opacity: 1;
    pointer-events: auto;
  }
  .qrow:hover .pgn,
  .qrow:focus-within .pgn {
    opacity: 0;
  }

  .err-wrap {
    flex: none;
    height: 0;
    overflow: hidden;
  }
  .errbar {
    display: flex;
    align-items: center;
    gap: var(--well-pad);
    height: var(--row);
    border-radius: var(--r-inner);
    padding: 0 var(--row-inset) 0 var(--text-inset);
    margin-bottom: var(--gap);
    background: var(--err-bg);
    box-shadow: inset 0 0 0 1px var(--err-line);
    color: var(--err-fg);
    font-size: 11px;
  }
  .errtxt {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .stage {
    position: relative;
    width: 100%;
    flex: 1 1 auto;
    min-height: 0;
    max-height: var(--stage-h);
    border-radius: var(--r-outer);
    margin-bottom: var(--gap);
    overflow: hidden;
    background: var(--well);
  }
  .stage::after {
    content: '';
    position: absolute;
    inset: 0;
    border-radius: inherit;
    box-shadow: var(--well-shadow);
    pointer-events: none;
    z-index: 2;
  }
  .dot-canvas {
    position: absolute;
    left: 0;
    top: 50%;
    transform: translateY(-50%);
    display: block;
    width: 100%;
    height: var(--stage-h);
  }

  .foot {
    flex: none;
    height: var(--btn);
  }
  .foot-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--gap);
    height: 100%;
  }

  .dock-status {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    padding-left: var(--text-inset);
    height: 100%;
  }
  .status-icon-slot {
    flex: none;
    width: 0;
    height: var(--icon);
    overflow: hidden;
    opacity: 0;
    display: inline-flex;
    align-items: center;
  }
  .status-icon {
    position: relative;
    width: var(--icon);
    height: var(--icon);
    flex: none;
  }
  .orb, .chk {
    position: absolute;
    inset: 0;
    width: var(--icon);
    height: var(--icon);
  }
  .orb {
    color: var(--ink);
    opacity: 0;
    transform: scale(.65);
    transition: opacity var(--fast) ease, transform var(--fast) ease;
  }
  .chk {
    color: var(--ok-fg);
    opacity: 0;
    transition: opacity var(--fast) ease;
  }
  .chk path {
    stroke-dasharray: 20;
    stroke-dashoffset: 20;
    transition: stroke-dashoffset var(--fast) ease;
  }

  .dock-status[data-tone="running"] .orb {
    opacity: 1;
    transform: scale(1);
  }
  .dock-status[data-tone="saved"] .chk {
    opacity: 1;
  }
  .dock-status[data-tone="saved"] .chk path {
    stroke-dashoffset: 0;
  }

  .status-txt {
    font-weight: 500;
    color: var(--ink);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .dock-status[data-tone="running"] .status-txt {
    background-image: linear-gradient(100deg, var(--ink-2) 38%, var(--ink) 50%, var(--ink-2) 62%);
    background-repeat: no-repeat;
    background-size: 300% 100%;
    -webkit-background-clip: text;
    background-clip: text;
    color: transparent;
    animation: textShimmer 2.2s linear infinite;
  }
  @keyframes textShimmer {
    from { background-position: 100% 0; }
    to   { background-position: 0% 0; }
  }

  .meta-txt {
    margin-left: var(--gap);
    font-size: 11px;
    font-weight: 400;
    color: var(--ink-3);
    white-space: nowrap;
    flex: none;
  }
  .meta-txt:empty {
    display: none;
  }

  .dock-actions {
    flex: none;
    display: inline-flex;
    align-items: center;
  }

  .slot {
    flex: none;
    width: 0;
    height: var(--btn);
    display: inline-flex;
    align-items: center;
    justify-content: flex-start;
    overflow: hidden;
    opacity: 0;
    pointer-events: none;
  }

  .act-icons {
    position: relative;
    width: var(--icon);
    height: var(--icon);
    flex: none;
  }
  .act-ico {
    position: absolute;
    inset: 0;
    width: var(--icon);
    height: var(--icon);
    opacity: 0;
    transform: scale(.78);
    transition: opacity var(--fast) ease, transform var(--fast) ease;
  }
  #go[data-tone="idle"] .act-export,
  #go[data-tone="saved"] .act-export {
    opacity: 1;
    transform: scale(1);
  }
  #go[data-tone="failed"] .act-retry {
    opacity: 1;
    transform: scale(1);
  }
  .act-copy {
    opacity: 1;
    transform: scale(1);
  }
  #errcopy[data-copied="1"] .act-copy {
    opacity: 0;
    transform: scale(.78);
  }
  .act-copied {
    color: var(--ok-fg);
  }
  #errcopy[data-copied="1"] .act-copied {
    opacity: 1;
    transform: scale(1);
  }

  .tip {
    position: fixed;
    z-index: 20;
    pointer-events: none;
    padding: 4px 8px;
    border-radius: var(--r-inner);
    font-size: 11px;
    line-height: 14px;
    font-weight: 500;
    white-space: nowrap;
    background: var(--tip-bg);
    color: var(--tip-fg);
    backdrop-filter: blur(16px) saturate(180%);
    -webkit-backdrop-filter: blur(16px) saturate(180%);
    box-shadow: 0 4px 12px rgba(0, 0, 0, .18), inset 0 0 0 1px var(--tip-line);
    opacity: 0;
    transform: translateY(2px) scale(.97);
    transition: opacity var(--fast) ease, transform var(--fast) ease;
  }
  .tip.is-open {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
  .tip kbd {
    margin-left: 6px;
    padding: 0 4px;
    border-radius: var(--r-keycap);
    font: 500 10px/14px inherit;
    background: var(--tip-kbd-bg);
  }

  @media (prefers-reduced-motion: reduce) {
    *, *::before, *::after { animation: none !important; transition: none !important; }
    .dock-status[data-tone="running"] .status-txt { background: none; color: var(--ink); }
    .dock-status[data-tone="saved"] .chk path { stroke-dashoffset: 0; }
  }
</style>

<div id="app">
  <div class="body-acc" id="bodyacc">
    <div class="acc-layer" id="queuepanel">
      <div class="queue-well" id="queuewell">
        <div class="list-scroll" id="brows"></div>
        <div class="scroll-thumb" id="scrollthumb" aria-hidden="true"></div>
      </div>
    </div>

    <div class="acc-layer" id="stagepanel">
      <div class="stage" id="stage">
        <canvas class="dot-canvas" id="dotcanvas" aria-hidden="true"></canvas>
      </div>
    </div>
  </div>

  <div class="err-wrap" id="errwrap">
    <div class="errbar" id="errbar" role="alert">
      <span class="errtxt" id="errtxt"></span>
      <button class="btn btn-err" id="errcopy" type="button" aria-label="Copy error details" data-tip="Copy" data-kbd="C">
        <span class="act-icons" aria-hidden="true">
          <svg class="act-ico act-copy" viewBox="0 0 14 14" fill="none">
            <rect x="4.75" y="4.75" width="7" height="7" rx="1.25" stroke="currentColor" stroke-width="1.5"/>
            <path d="M2.5 8.75v-5A1.25 1.25 0 0 1 3.75 2.5h5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
          </svg>
          <svg class="act-ico act-copied" viewBox="0 0 14 14" fill="none">
            <path d="M3 6.8 5.8 9.5l5.2-5.6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        </span>
        <span class="kbd-badge" aria-hidden="true">C</span>
      </button>
      <button class="btn btn-err" id="errclose" type="button" aria-label="Dismiss error" data-tip="Dismiss" data-kbd="Esc">
        <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
          <path d="M3.5 3.5l7 7M10.5 3.5l-7 7" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
        </svg>
        <span class="kbd-badge" aria-hidden="true">Esc</span>
      </button>
    </div>
  </div>

  <footer class="foot">
    <div class="foot-row">
      <div class="dock-status" id="dockstatus" data-tone="idle">
        <span class="status-icon-slot" id="statusiconslot" aria-hidden="true">
          <span class="status-icon">
            <svg class="orb" id="orb" viewBox="0 0 14 14">
              <circle cx="10.6" cy="7" r="1.05" fill="currentColor"></circle>
              <circle cx="7" cy="10.6" r="1.05" fill="currentColor"></circle>
              <circle cx="3.4" cy="7" r="1.05" fill="currentColor"></circle>
              <circle cx="7" cy="3.4" r="1.05" fill="currentColor"></circle>
            </svg>
            <svg class="chk" id="chk" viewBox="0 0 14 14" fill="none">
              <path d="M3 6.8 5.8 9.5l5.2-5.6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
          </span>
        </span>
        <span class="status-txt" id="status">Document</span>
        <span class="meta-txt" id="meta"></span>
      </div>

      <div class="dock-actions">
        <span class="slot" id="pinslot">
          <button class="btn btn-sec" id="pin" type="button" aria-label="Queue selection" data-tip="Pin" data-kbd="P" tabindex="-1" disabled>
            <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <path d="M7 2.75v8.5M2.75 7h8.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
            </svg>
            <span class="kbd-badge" aria-hidden="true">P</span>
          </button>
        </span>

        <span class="slot" id="clearslot">
          <button class="btn btn-sec" id="qclear" type="button" aria-label="Clear queue" data-tip="Clear" data-kbd="\u2303\u232B" tabindex="-1" disabled>
            <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <path d="M2.5 4h9M5.25 4V2.75A.75.75 0 0 1 6 2h2a.75.75 0 0 1 .75.75V4M3.75 4l.5 6.85a1 1 0 0 0 1 .9h3.5a1 1 0 0 0 1-.9L10.25 4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
            <span class="kbd-badge" aria-hidden="true">\u232B</span>
          </button>
        </span>

        <span class="slot" id="goslot" style="width: var(--btn); opacity: 1; pointer-events: auto; overflow: visible;">
          <button class="btn btn-primary" id="go" type="button" data-tone="idle" aria-label="Export document" data-tip="Export" data-kbd="\u21B5">
            <span class="act-icons" aria-hidden="true">
              <svg class="act-ico act-export" viewBox="0 0 14 14" fill="none">
                <path d="M7 2v6.75M4.5 6.25 7 8.75l2.5-2.5M2.5 10.25v.75A1.25 1.25 0 0 0 3.75 12.25h6.5a1.25 1.25 0 0 0 1.25-1.25v-.75" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
              </svg>
              <svg class="act-ico act-retry" viewBox="0 0 14 14" fill="none">
                <path d="M11.25 7a4.25 4.25 0 1 1-1.08-2.82M11.25 2.25v2.25H9" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
              </svg>
            </span>
            <span class="kbd-badge" aria-hidden="true">\u21B5</span>
          </button>
        </span>

        <span class="slot" id="cancelslot">
          <button class="btn btn-sec" id="cancelbtn" type="button" aria-label="Cancel export" data-tip="Cancel" data-kbd="Esc" tabindex="-1" disabled>
            <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <path d="M3.5 3.5l7 7M10.5 3.5l-7 7" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
            </svg>
            <span class="kbd-badge" aria-hidden="true">Esc</span>
          </button>
        </span>
      </div>
    </div>
  </footer>

  <div class="tip" id="tip" role="tooltip" aria-hidden="true"></div>
  <span class="sr-only" id="live" aria-live="polite"></span>
</div>

<script>
(()=>{function le(e){return!!e&&typeof e=="object"&&!Array.isArray(e)}function Te(e,t){if(!(e.runId===void 0||e.runId===null)){if(typeof e.runId!="number"||!Number.isFinite(e.runId))throw new TypeError(\`\${t}: runId must be a finite number\`);return e.runId}}function Ht(e,t){if(!Array.isArray(e))throw new TypeError(\`\${t}: nodes must be an array\`);return e.map((n,r)=>{if(!le(n)||typeof n.id!="string"||typeof n.name!="string")throw new TypeError(\`\${t}.nodes[\${r}]: expected { id: string, name: string }\`);if(n.page!==void 0&&typeof n.page!="string")throw new TypeError(\`\${t}.nodes[\${r}].page: expected string\`);return n.page!==void 0?{id:n.id,name:n.name,page:n.page}:{id:n.id,name:n.name}})}function vn(e){if(!Number.isSafeInteger(e.tick)||e.tick<=0)throw new TypeError("scan-tick: bad tick");return{type:"scan-tick",tick:e.tick}}function Lt(e){if(e==null)return null;if(!le(e)||typeof e.type!="string")throw new TypeError("HostToUiMessage: expected object with string type");switch(e.type){case"scan-tick":return vn(e);case"selection":return{type:"selection",nodes:Ht(e.nodes,"selection")};case"resolved-nodes":return{type:"resolved-nodes",nodes:Ht(e.nodes,"resolved-nodes")};case"cancelled":{let t=Te(e,"cancelled");return t!==void 0?{type:"cancelled",runId:t}:{type:"cancelled"}}case"progress":{let t=Te(e,"progress");if(typeof e.done!="number"||!Number.isFinite(e.done))throw new TypeError("progress: done must be a finite number");if(typeof e.total!="number"||!Number.isFinite(e.total))throw new TypeError("progress: total must be a finite number");if(e.phase!==void 0&&typeof e.phase!="string")throw new TypeError("progress: phase must be a string");if(e.weightDone!==void 0&&(typeof e.weightDone!="number"||!Number.isFinite(e.weightDone)))throw new TypeError("progress: weightDone must be a finite number");if(e.weightTotal!==void 0&&(typeof e.weightTotal!="number"||!Number.isFinite(e.weightTotal)))throw new TypeError("progress: weightTotal must be a finite number");let n={type:"progress",done:e.done,total:e.total};return t!==void 0&&(n.runId=t),e.phase!==void 0&&(n.phase=e.phase),e.weightDone!==void 0&&(n.weightDone=e.weightDone),e.weightTotal!==void 0&&(n.weightTotal=e.weightTotal),n}case"snapshot":{let t=Te(e,"snapshot");if(typeof e.b64!="string")throw new TypeError("snapshot: b64 must be a string");if(typeof e.width!="number"||!Number.isFinite(e.width))throw new TypeError("snapshot: width must be a finite number");if(typeof e.height!="number"||!Number.isFinite(e.height))throw new TypeError("snapshot: height must be a finite number");if(e.index!==void 0&&(typeof e.index!="number"||!Number.isFinite(e.index)))throw new TypeError("snapshot: index must be a finite number");if(e.total!==void 0&&(typeof e.total!="number"||!Number.isFinite(e.total)))throw new TypeError("snapshot: total must be a finite number");let n={type:"snapshot",b64:e.b64,width:e.width,height:e.height};return t!==void 0&&(n.runId=t),e.index!==void 0&&(n.index=e.index),e.total!==void 0&&(n.total=e.total),n}case"image":{let t=Te(e,"image");if(typeof e.path!="string"||!e.path)throw new TypeError("image: path must be a non-empty string");if(typeof e.b64!="string")throw new TypeError("image: b64 must be a string");let n={type:"image",path:e.path,b64:e.b64};return t!==void 0&&(n.runId=t),n}case"doc":{let t=Te(e,"doc");if(typeof e.ok!="boolean")throw new TypeError("doc: ok must be a boolean");if(e.ok){En(e.value);let r={type:"doc",ok:!0,value:e.value};return t!==void 0&&(r.runId=t),r}if(typeof e.error!="string")throw new TypeError("doc: error must be a string when ok is false");let n={type:"doc",ok:!1,error:e.error};return t!==void 0&&(n.runId=t),n}default:throw new TypeError(\`HostToUiMessage: unknown type \${JSON.stringify(e.type)}\`)}}function En(e){if(!le(e))throw new TypeError("DesignDoc: expected object");if(typeof e.name!="string")throw new TypeError("DesignDoc: name must be a string");if(!le(e.document)||e.document.type!=="DOCUMENT"||!Array.isArray(e.document.children))throw new TypeError('DesignDoc: document must have type "DOCUMENT" and children array');if(!le(e.images))throw new TypeError("DesignDoc: images must be an object");if(!le(e._origin)||e._origin.kind!=="plugin"||!Array.isArray(e._origin.selection))throw new TypeError('DesignDoc: _origin must have kind "plugin" and selection array');return e}var R={width:280,pad:12,btn:28},ue=R.pad*2+R.btn,Ke=14,$=32,Pt=($-R.btn)/2,Ge=5,mt=$/2,$e=Ge*$+mt,de=4,H=8,Ie=12,Bt=Ie-de,Ut=4,Ct=de+H,Ye=R.width-R.pad*2,Z=160,ht=ue+Math.max(Z+H,$e+de*2+H+$+H),we={k:"idle"};function gt({k:e="idle",queueCount:t=0}={}){if(e==="running"||e==="saved")return Z+H;let n=Math.max(0,Number(t)||0);return n>0?(n>Ge?$e:n*$)+de*2+H:0}function Wt({k:e="idle",queueCount:t=0,hasError:n=!1}={}){let r=e==="running"||e==="saved",i=ue+gt({k:e,queueCount:t});return!r&&n&&(i+=$+H),Math.max(ue,Math.min(ht,Math.round(i)))}function Tn(e){let t=Number(e);return!Number.isFinite(t)||t<0?"":t<1024?\`\${Math.round(t)} B\`:t<1024*1024?\`\${Math.round(t/1024)} KB\`:\`\${(t/(1024*1024)).toFixed(1)} MB\`}function wn(e,t=0,n=0,r=0){let i=Math.max(0,Math.min(1,Number(r)||0));if(e==="scan")return null;if(e==="pack"||e==="saved")return Math.max(i,1);let o=Number(n)||0;if(o<=0)return Math.max(i,1);let s=Math.max(0,Number(t)||0);return Math.max(i,Math.min(1,s/o))}function Kt(e,t){switch(t.type){case"start":return e.k==="idle"||e.k==="failed"||e.k==="saved"?{k:"running",phase:"scan",done:0,total:0,weightDone:0,weightTotal:0,highWater:0}:e;case"cancel":return e.k==="running"?we:e;case"progress":{if(e.k!=="running")return e;if(t.phase){let n=t.done??0,r=t.total??0,i=t.weightDone??0,o=t.weightTotal??0,s=wn(t.phase,i,o,e.highWater??0),l=s===null?e.highWater??0:s;return{k:"running",phase:t.phase,done:n,total:r,weightDone:i,weightTotal:o,highWater:l}}return{k:"running",phase:null,done:t.done,total:t.total,weightDone:0,weightTotal:0,highWater:e.highWater??0}}case"done":return e.k==="running"?{k:"saved",bytes:typeof t.bytes=="number"?t.bytes:null}:e;case"fail":return{k:"failed",error:t.error};case"dismissError":return e.k==="failed"?we:e;case"settle":return e.k==="saved"?we:e;default:return e}}function Gt(e,t=0){let n={verb:"",meta:"",label:"",ratio:null,hint:"",phase:""},r=Number(t)||0;switch(e.k){case"idle":{let i=r>0?\`Export \${r} \${r===1?"layer":"layers"}\`:"Export document";return{...n,tone:"idle",verb:i,label:i,disabled:!1}}case"running":{let i="Exporting",o=e.phase?e.phase==="scan"?null:e.highWater??0:e.total?Math.min(.99,Math.max(0,e.done/e.total)):null,s=o===null?null:Math.min(99,Math.floor(o*100)),l=e.phase==="scan"?Math.max(0,Number(e.done)||0):0,u=e.phase==="scan"?l>0?\`\${l} \${l===1?"node":"nodes"}\`:"":s!==null&&s>0?\`\${s}%\`:"",d=u?\`\${i} \${u}\`:i;return{...n,tone:"running",verb:i,meta:u,label:d,disabled:!0,ratio:o,phase:e.phase||""}}case"saved":{let i="Saved",o=e.bytes!=null?Tn(e.bytes):"";return{...n,tone:"saved",verb:i,meta:o,label:o?\`\${i} \${o}\`:i,disabled:!1}}case"failed":return{...n,tone:"failed",verb:"Retry",label:"Retry",disabled:!1,hint:String(e.error).split(\`
\`)[0]};default:return{...n,tone:"idle",verb:"Export document",label:"Export document",disabled:!0}}}var yt=200,In=10;function zt(e){return e<0?0:e>1?1:e}function Mn(e){let t=zt(e);return t>=1?1:1-Math.pow(2,-In*t)}function D(e,t,n){return e+(t-e)*n}var $t=R.btn+H,An=Ke+H,Yt=-H;function xt({k:e="idle",queueCount:t=0,hasFreshSel:n=!1,hasError:r=!1}={}){let i=Math.max(0,Math.round(Number(t)||0)),o=e==="running"||e==="saved",s=!o&&i>0,l=!o&&!!r,u=gt({k:e,queueCount:i}),d=Wt({k:e,queueCount:i,hasError:l}),f=l?$+H:0,m=e!=="running",v=e==="running",A=!o&&!!n,E=s;return{k:e,queueCount:i,scrollable:s&&i>Ge,bodyH:u,errH:f,hostH:d,queueOpacity:s?1:0,queueY:s?0:Yt,stageOpacity:o?1:0,stageY:o?0:Yt,stageAlive:o,errOpacity:l?1:0,statusIconW:o?An:0,statusIconOpacity:o?1:0,pinW:A?$t:0,clearW:E?$t:0,goW:m?R.btn:0,cancelW:v?R.btn:0,pinOpacity:A?1:0,clearOpacity:E?1:0,goOpacity:m?1:0,cancelOpacity:v?1:0}}function Me(e,t,n=yt){return{type:"transition",from:{...e},to:{...t},durationMs:Math.max(0,Number(n)||0)}}function Ae(e,t){let{from:n,to:r,durationMs:i}=e,o=i<=0?1:zt(t/i),s=Mn(o),l=Math.max(ue,Math.min(ht,Math.round(D(n.hostH,r.hostH,s)))),u=Math.max(0,Math.round(D(n.errH,r.errH,s))),d=Math.max(0,l-ue-u),f=Number(D(n.queueOpacity,r.queueOpacity,s).toFixed(4)),m=Number(D(n.stageOpacity,r.stageOpacity,s).toFixed(4)),v=Number(D(n.errOpacity,r.errOpacity,s).toFixed(4));return{rawT:o,e:s,done:o>=1,k:r.k,queueCount:r.queueCount,hostH:l,errH:u,bodyH:d,scrollable:!!(r.scrollable&&o>=1),stageKeepAlive:!!(r.stageAlive||n.stageAlive&&o<1),queueOpacity:f,queueY:Number(D(n.queueY,r.queueY,s).toFixed(2)),queueVisible:f>.005||r.queueOpacity>0,stageOpacity:m,stageY:Number(D(n.stageY,r.stageY,s).toFixed(2)),stageVisible:m>.005||r.stageOpacity>0,errOpacity:v,errVisible:u>0||v>.005||r.errOpacity>0,statusIconW:Number(D(n.statusIconW,r.statusIconW,s).toFixed(2)),statusIconOpacity:Number(D(n.statusIconOpacity,r.statusIconOpacity,s).toFixed(4)),pinW:Number(D(n.pinW,r.pinW,s).toFixed(2)),clearW:Number(D(n.clearW,r.clearW,s).toFixed(2)),goW:Number(D(n.goW,r.goW,s).toFixed(2)),cancelW:Number(D(n.cancelW,r.cancelW,s).toFixed(2)),pinOpacity:Number(D(n.pinOpacity,r.pinOpacity,s).toFixed(4)),clearOpacity:Number(D(n.clearOpacity,r.clearOpacity,s).toFixed(4)),goOpacity:Number(D(n.goOpacity,r.goOpacity,s).toFixed(4)),cancelOpacity:Number(D(n.cancelOpacity,r.cancelOpacity,s).toFixed(4))}}function Xt(e,t){return{k:t.k,queueCount:t.queueCount,scrollable:e.scrollable,bodyH:e.bodyH,errH:e.errH,hostH:e.hostH,queueOpacity:e.queueOpacity,queueY:e.queueY,stageOpacity:e.stageOpacity,stageY:e.stageY,stageAlive:e.stageKeepAlive,errOpacity:e.errOpacity,statusIconW:e.statusIconW,statusIconOpacity:e.statusIconOpacity,pinW:e.pinW,clearW:e.clearW,goW:e.goW,cancelW:e.cancelW,pinOpacity:e.pinOpacity,clearOpacity:e.clearOpacity,goOpacity:e.goOpacity,cancelOpacity:e.cancelOpacity}}var Se=650,Xe=40;function Vt(e){let t=String(e??"document"),n=2166136261;for(let r=0;r<t.length;r+=1)n^=t.charCodeAt(r),n=Math.imul(n,16777619);return(n>>>0)%1e5/100}var Sn={a:[.84,.87,.93],b:[.64,.68,.76],c:[.76,.79,.86],d:[.52,.57,.66]},kn={a:[.18,.2,.25],b:[.34,.37,.44],c:[.24,.27,.33],d:[.44,.48,.55]};function fe(e){let t=Number(e);return Number.isFinite(t)?t<=0?0:t>=1?1:t:0}function ze(e){return 1-(1-fe(e))**3}function bt(e,t,n){if(t===e)return n>=t?1:0;let r=fe((n-e)/(t-e));return r*r*(3-2*r)}function On(e,t){let n=Math.max(1,Math.min(Number(e)||0,Number(t)||0)),r=(Number(e)||n)/n*.45+.55,i=(Number(t)||n)/n*.45+.55;return Math.hypot(r,i)*1.1+.22}function _n(e,t,n,r=10,i=8){let o=Math.min(4,Array.isArray(e)?e.length:0);if(o<=0)return[];let s=Math.max(1,t-r*2),l=Math.max(1,n-r*2);if(o===1)return[{x:r,y:r,w:s,h:l}];let u=m=>Math.max(1,Number(m&&m.w)||1)/Math.max(1,Number(m&&m.h)||1);if(o===2){if((u(e[0])+u(e[1]))/2>1.8){let A=(l-i)/2;return[{x:r,y:r,w:s,h:A},{x:r,y:r+A+i,w:s,h:A}]}let v=(s-i)/2;return[{x:r,y:r,w:v,h:l},{x:r+v+i,y:r,w:v,h:l}]}let d=(s-i)/2,f=(l-i)/2;return o===3?[{x:r,y:r,w:d,h:f},{x:r+d+i,y:r,w:d,h:f},{x:(t-d)/2,y:r+f+i,w:d,h:f}]:[{x:r,y:r,w:d,h:f},{x:r+d+i,y:r,w:d,h:f},{x:r,y:r+f+i,w:d,h:f},{x:r+d+i,y:r+f+i,w:d,h:f}]}function Rn({phase:e="scan",ratio:t=null,elapsedMs:n=0,hasTex:r=!1,texElapsedMs:i=0,finishMs:o=null,startFront:s=null,maxFront:l=1.65,reducedMotion:u=!1}={}){let d=Number.isFinite(Number(l))&&Number(l)>0?Number(l):1.65,f=ze(n/450);if(o!=null&&Number.isFinite(o)&&o>=0){let v=fe(o/Se),A=ze(v),E=s!=null&&Number.isFinite(s)?s:-.08+Math.pow(.96,.72)*(d*.88);return{uFront:E+(d+.25-E)*A,uLoad:(1-ze(v/.45))*.85,uPre:0,uK:(u?.2:.6)*(1-bt(.25,1,v))}}if(e==="scan"||t===null||t===void 0)return{uLoad:f,uPre:r?.35*ze(i/700):0,uFront:-1,uK:1};let m=Math.min(.96,fe(t));return{uFront:-.08+Math.pow(m,.72)*(d*.88),uPre:r?bt(0,.35,m)*.85*(1-bt(.85,1,m)):0,uLoad:f*(1-.15*m),uK:u?.2:.78-.18*m}}var Dn=\`
attribute vec2 aPos;
void main() { gl_Position = vec4(aPos, 0.0, 1.0); }
\`,Fn=\`
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif

uniform vec2 uRes;
uniform vec2 uMouse;
uniform float uHover;
uniform float uDpr, uT, uAge, uPulse, uLoad, uPre, uFront, uK, uSeed, uRadius, uDark;
uniform vec3 uA, uB, uC, uD;
uniform sampler2D uTex;
uniform float uHasTex;

float sq(float x) { return x * x; }
vec3 sq3(vec3 x) { return x * x; }
mat2 rot(float a) { float c = cos(a), s = sin(a); return mat2(c, -s, s, c); }

float sdBox(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + r;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

float field(vec2 q, float t, float wall, float th) {
  float l = length(q);
  vec2 w = rot(t * 0.16 + 0.5 * sin(t * 0.23 + l * 1.6)) * q;
  float n = sin(w.x * 2.2 + 1.2 * sin(w.y * 1.6 + t * 0.45) + t * 0.6);
  float m = sin(w.y * 1.8 - t * 0.38 + 1.0 * sin(w.x * 1.4 - t * 0.3));
  float f = n * 0.6 + m * 0.4;
  float e = sin(th - t * 0.65 + 1.2 * sin(t * 0.27));
  f = mix(f, e * 0.9 + f * 0.25, wall);
  return smoothstep(-0.8, 1.0, f);
}

float dots(vec2 p, float pitch, float r, float soft) {
  vec2 g = vec2(pitch, pitch * 1.7320508);
  vec2 a = mod(p, g) - g * 0.5;
  vec2 b = mod(p + g * 0.5, g) - g * 0.5;
  float d = min(length(a), length(b));
  return 1.0 - smoothstep(r - soft, r + soft, d);
}

vec3 picture(vec2 uv, float s) {
  vec2 p = uv * 2.0 - 1.0;
  float a = sin(p.x * 1.7 + s * 3.1 + 1.3 * sin(p.y * 1.3 + s));
  float b = sin(p.y * 2.1 - s * 2.3 + 1.1 * sin(p.x * 1.9 - s * 1.7));
  float c = sin((p.x + p.y) * 1.2 + s * 5.0);
  vec3 col = mix(uA, uB, a * 0.5 + 0.5);
  col = mix(col, uC, smoothstep(-0.2, 0.8, b) * 0.7);
  col = mix(col, uD, smoothstep(0.2, 1.0, c) * 0.6);
  float d = length(p - vec2(sin(s * 4.0) * 0.4, cos(s * 2.7) * 0.35));
  col += (1.0 - smoothstep(0.0, 0.9, d)) * 0.22;
  col *= 0.78 + 0.22 * uv.y;
  return clamp(col, 0.0, 1.0);
}

float h1(float n) { return fract(sin(n * 1.731 + 0.37) * 143.758); }

float ringShape(vec2 q, float seed, float t) {
  vec2 o = (vec2(h1(seed), h1(seed + 3.1)) - 0.5) * 0.34;
  vec2 p = q - o;
  float a = atan(p.y, p.x);
  return length(p) * (1.0
    + (0.03 + 0.05 * h1(seed + 5.3)) * sin(2.0 * a + 6.28 * h1(seed + 7.7) + t * 0.45)
    + (0.02 + 0.04 * h1(seed + 9.1)) * sin(3.0 * a + 6.28 * h1(seed + 1.9) + t * 0.7)
    + 0.018 * sin(5.0 * a + 6.28 * h1(seed + 4.4) - t * 1.1));
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = h1(i.x + i.y * 57.0);
  float b = h1(i.x + 1.0 + i.y * 57.0);
  float c = h1(i.x + (i.y + 1.0) * 57.0);
  float d = h1(i.x + 1.0 + (i.y + 1.0) * 57.0);
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

float fbm(vec2 p) {
  float v = 0.0;
  float w = 0.5;
  for (int i = 0; i < 5; i++) {
    v += w * vnoise(p);
    p = rot(0.6) * p * 2.03 + 11.7;
    w *= 0.5;
  }
  return v;
}

float depth(vec2 uv) {
  float s = 0.0;
  for (int i = 0; i < 8; i++) {
    float a = float(i) * 0.7854;
    vec4 tex = texture2D(uTex, uv + vec2(cos(a), sin(a)) * 0.022);
    s += dot(tex.rgb, vec3(0.3, 0.59, 0.11)) * tex.a;
  }
  return 1.0 - s / 8.0;
}

vec4 photoRgba(vec2 uv, float k) {
  float d = depth(uv);
  vec2 dir = uv - 0.5;
  vec2 p = uv - dir * k * (0.1 + 0.22 * d);
  vec2 ca = dir * 0.008 * k;
  vec4 cG = texture2D(uTex, p);
  float r = texture2D(uTex, p - ca).r;
  float b = texture2D(uTex, p + ca).b;
  return vec4(r, cG.g, b, cG.a);
}

void main() {
  vec2 res = uRes / uDpr;
  vec2 px = gl_FragCoord.xy / uDpr;
  vec2 c = px - res * 0.5;
  vec2 q = c / (min(res.x, res.y) * 0.5);
  float t = uT;

  float inside = -sdBox(c, res * 0.5, uRadius);
  float edge = smoothstep(0.0, 10.0, inside);
  float span = min(res.x, res.y) * 0.5;
  float rim = -sdBox(c, res * 0.5, span * 0.9) / span;
  float wall = 1.0 - smoothstep(0.0, 0.55, rim);
  vec2 ed = (res * 0.5 - abs(c)) / span;
  float corner = (1.0 - smoothstep(0.0, 0.6, ed.x)) * (1.0 - smoothstep(0.0, 0.6, ed.y));
  float th = atan(c.y / res.y, c.x / res.x);

  float pitch = 3.2;
  float P = 1.45;
  float age = mod(uAge, P);
  float age2 = age + P;
  float seedBase = floor(uSeed * 17.0);
  float n1 = floor(uAge / P) + seedBase;
  float n2 = n1 - 1.0;
  float R = age * (0.85 + 0.25 * h1(n1 + 2.2)) - 0.15;
  float R2 = age2 * (0.85 + 0.25 * h1(n2 + 2.2)) - 0.15;
  float w1 = 0.26 + 0.16 * h1(n1 + 8.8);
  float w2 = 0.26 + 0.16 * h1(n2 + 8.8);
  float fade = (1.0 - smoothstep(1.6, 2.9, age)) * smoothstep(0.0, 0.7, age);
  float fade2 = (1.0 - smoothstep(1.6, 2.9, age2)) * step(P, uAge);

  vec2 qr = mix(q, c / (res * 0.5), 0.55);
  float qrl = length(qr);
  float qra = atan(qr.y, qr.x);
  float qn = qrl * (1.0
    + 0.045 * sin(2.0 * qra + uT * 0.45 + 4.1 + uSeed * 1.7)
    + 0.03 * sin(3.0 * qra + uT * 0.7 + uSeed * 2.3)
    + 0.015 * sin(5.0 * qra - uT * 1.1 + 1.7 + uSeed * 3.1));

  vec2 dm = q - uMouse;
  float mh = exp(-dot(dm, dm) / 0.16) * uHover;
  float s1 = ringShape(q, n1, uT) - mh * 0.6;
  float s2 = ringShape(q, n2, uT) - mh * 0.6;
  float ring = exp(-sq((s1 - R) / w1)) * fade
    + exp(-sq((s2 - R2) / w2)) * fade2;
  float tilt = 0.38 + (h1(uSeed * 0.37) - 0.5) * 0.52;
  vec2 lp = rot(tilt) * (c - normalize(c + 1e-4) * ring * 10.0 + normalize(dm + 1e-4) * mh * 14.0);
  lp += 4.2 * vec2(
    sin(q.y * 1.8 + t * 0.32) + sin(q.x * 1.2 - t * 0.2),
    cos(q.x * 1.7 - t * 0.28) + sin(q.y * 1.4 + t * 0.22)
  );
  float soft = 0.55 + (1.0 - edge) * 1.5;

  float fr = field(q, t, wall, th);
  float fg = field(q, t + 0.03, wall, th);
  float fb = field(q, t + 0.06, wall, th);
  vec3 Rc = R + vec3(-0.018, 0.0, 0.018);
  vec3 R2c = R2 + vec3(-0.018, 0.0, 0.018);
  vec3 bend = (vec3(fr, fg, fb) - 0.5) * 0.85;
  vec3 qw1 = vec3(s1) + bend;
  vec3 qw2 = vec3(s2) + bend;
  vec3 rings = min(vec3(1.0), 1.2 * (
    exp(-sq3((qw1 - Rc) / w1)) * fade +
    exp(-sq3((qw2 - R2c) / w2)) * fade2));
  rings *= mix(0.65, 1.0, uPulse);
  fr = rings.r;
  fg = rings.g;
  fb = rings.b;
  vec2 o1 = vec2(pitch * 0.5, pitch * 0.2887);
  vec2 o2 = vec2(0.0, pitch * 0.5774);
  vec3 f = max(vec3(fr, fg, fb), vec3(0.08 * fade));
  vec3 r = pitch * 0.32 * (0.35 + 0.65 * f);
  vec3 dd = vec3(
    dots(lp + o1, pitch, r.r, soft),
    dots(lp, pitch, r.g, soft),
    dots(lp + o2, pitch, r.b, soft)
  );
  dd = mix(vec3(dot(dd, vec3(0.333))), dd, 0.28);
  vec3 load = (dd * 0.55 + 0.25) * f * sqrt(f) * (1.0 + 0.65 * corner) * (1.0 + 1.8 * mh)
    * (1.0 + mix(0.35, 0.9, uDark) * (1.0 - smoothstep(0.0, span * 0.32, inside)))
    * edge * uLoad;

  vec2 uv = px / res;
  vec2 wob = vec2(
    sin(uv.y * 7.0 + t * 3.0) + sin(uv.x * 4.3 - t * 2.0),
    cos(uv.x * 6.0 - t * 2.5) + sin(uv.y * 5.1 + t * 1.7)
  );
  float show = (1.0 - smoothstep(uFront - 0.14, uFront + 0.04, qn)) * step(-0.2, uFront);
  float K = exp(-sq((qrl - uFront) / 0.18)) * uK;
  vec2 uw = 0.5 + (uv - 0.5) * (1.0 - 0.12 * K) + wob * 0.018 * K;
  vec4 picSample = uHasTex > 0.5
    ? photoRgba(0.5 + (uv - 0.5) + wob * 0.008 * K, K)
    : vec4(picture(uw, uSeed), 1.0);
  float hd = dots(lp, pitch * 1.15, pitch * 0.36, 1.0);
  vec3 tintLift = mix(vec3(-0.02), vec3(0.06), uDark);
  vec3 pic = clamp(mix(picSample.rgb, picSample.rgb * (0.68 + 0.44 * hd) + tintLift * hd, K * 0.55), 0.0, 1.0);
  pic *= mix(1.0, edge, K * 0.45);
  float picAlpha = clamp(picSample.a, 0.0, 1.0);

  float la = max(load.r, max(load.g, load.b));
  vec3 lightInk = vec3(0.11, 0.12, 0.15) + (load - vec3(la)) * 0.18;
  vec3 lrgb = mix(lightInk, load, uDark);
  float lal = mix(la * 0.62, la, uDark);

  if (uHasTex > 0.5 && uPre > 0.0) {
    vec4 srcSample = texture2D(uTex, uv);
    vec3 src = srcSample.rgb;
    vec2 e = vec2(0.004, 0.0);
    float l0 = dot(src, vec3(0.3, 0.59, 0.11));
    float gx = dot(texture2D(uTex, uv + e.xy).rgb - texture2D(uTex, uv - e.xy).rgb, vec3(0.33));
    float gy = dot(texture2D(uTex, uv + e.yx).rgb - texture2D(uTex, uv - e.yx).rgb, vec3(0.33));
    float detail = smoothstep(0.03, 0.25, length(vec2(gx, gy))) * (1.0 - smoothstep(0.85, 0.97, l0));
    float n = fbm(uv * vec2(3.2, 4.0) + vec2(uT * 0.05, -uT * 0.03));
    float vis = smoothstep(0.45, 1.0, detail + (n - 0.5) * 0.45) * uPre * edge * srcSample.a;
    float dotMask = dot(dd, vec3(0.333));
    vec3 darkPre = max(lrgb, src * (0.45 + 0.55 * vis));
    vec3 lightPre = mix(lrgb, src, vis * dotMask * 0.42);
    lrgb = mix(lightPre, darkPre, uDark);
    lal = max(lal, vis * mix(dotMask * 0.16, 0.38, uDark));
  }

  vec4 outc = mix(vec4(clamp(lrgb, 0.0, 1.0), clamp(lal, 0.0, 1.0)), vec4(pic, picAlpha), show);
  vec3 Fc = uFront + vec3(-0.022, 0.0, 0.022);
  vec3 fring = exp(-sq3((vec3(qn) - Fc) / 0.11)) * uK * edge
    * step(-0.2, uFront) * (0.45 + 0.85 * dot(dd, vec3(0.333)));
  float fmax = max(fring.r, max(fring.g, fring.b));
  float darkA = min(1.0, fmax * 0.72);
  float lightA = min(0.55, fmax * 0.55);
  vec3 darkRgb = outc.rgb + fring * 0.72;
  vec3 lightRgb = mix(outc.rgb, vec3(0.84, 0.86, 0.90), lightA * 0.55);
  outc.rgb = mix(lightRgb, darkRgb, uDark);
  outc.a = clamp(max(outc.a, mix(lightA, darkA, uDark)), 0.0, 1.0);
  gl_FragColor = vec4(clamp(outc.rgb, 0.0, 1.0) * outc.a, outc.a);
}
\`;function jt(e,{orbCircles:t=[],getDark:n=()=>!0,defaultWidth:r=Ye,defaultHeight:i=Z}={}){let o=null,s=!1,l=null,u=null,d=null,f=null,m=[],v=!1,A=!1,E=0,q=0,j=0,_=0,qe=0,ye=!1,xe="scan",C=null,re=0,ct=null,lt=0,be=0,He=1,k=1,Le=0,Pe=-1,ce={x:0,y:0,on:0},X={x:0,y:0,on:0},kt=typeof window<"u"&&window.matchMedia?window.matchMedia("(prefers-reduced-motion: reduce)"):null;function Ot(){return!!(kt&&kt.matches)}function hn(){if(!e)return!1;try{o=e.getContext("webgl",{alpha:!0,premultipliedAlpha:!0,antialias:!1})}catch(y){console.error("[plugin:canvas]",y),o=null}if(!o)return!1;let a=(y,S)=>{let x=o.createShader(y);return o.shaderSource(x,S),o.compileShader(x),o.getShaderParameter(x,o.COMPILE_STATUS)?x:(o.deleteShader(x),null)},c=a(o.VERTEX_SHADER,Dn),p=a(o.FRAGMENT_SHADER,Fn);if(!c||!p)return c&&o.deleteShader(c),p&&o.deleteShader(p),o=null,!1;if(l=o.createProgram(),o.attachShader(l,c),o.attachShader(l,p),o.linkProgram(l),o.deleteShader(c),o.deleteShader(p),!o.getProgramParameter(l,o.LINK_STATUS))return o.deleteProgram(l),l=null,o=null,!1;o.useProgram(l);let b=o.createBuffer();o.bindBuffer(o.ARRAY_BUFFER,b),o.bufferData(o.ARRAY_BUFFER,new Float32Array([-1,-1,1,-1,-1,1,1,1]),o.STATIC_DRAW);let g=o.getAttribLocation(l,"aPos");o.enableVertexAttribArray(g),o.vertexAttribPointer(g,2,o.FLOAT,!1,0,0),u={};for(let y of["uRes","uMouse","uHover","uDpr","uT","uAge","uPulse","uLoad","uPre","uFront","uK","uSeed","uRadius","uDark","uA","uB","uC","uD","uTex","uHasTex"])u[y]=o.getUniformLocation(l,y);return ut(),o.uniform1f(u.uHasTex,0),!0}function ut(){if(!s||!o||!u)return;let a=!!n(),c=a?Sn:kn;o.useProgram(l),o.uniform3fv(u.uA,c.a),o.uniform3fv(u.uB,c.b),o.uniform3fv(u.uC,c.c),o.uniform3fv(u.uD,c.d),o.uniform1f(u.uDark,a?1:0)}function dt(){if(!e)return;k=Math.min(2,typeof window<"u"&&window.devicePixelRatio||1);let a=Math.max(1,Math.round((e.clientWidth||r)*k)),c=Math.max(1,Math.round((e.clientHeight||i)*k));(e.width!==a||e.height!==c)&&(e.width=a,e.height=c),s&&o&&o.viewport(0,0,e.width,e.height)}if(s=hn(),!s&&e)try{f=e.getContext("2d")}catch(a){console.error("[plugin:canvas]",a),f=null}dt(),e&&e.addEventListener("webglcontextlost",a=>{a.preventDefault(),s=!1,o=null,l=null,u=null,d=null}),typeof MutationObserver<"u"&&typeof document<"u"&&new MutationObserver(ut).observe(document.documentElement,{attributes:!0,attributeFilter:["class","style"]});let gn=a=>{if(!v||!e)return;let c=e.getBoundingClientRect(),p=Math.max(1,Math.min(c.width,c.height)/2);ce.x=(a.clientX-c.left-c.width/2)/p,ce.y=-(a.clientY-c.top-c.height/2)/p,ce.on=a.clientX>=c.left&&a.clientX<=c.right&&a.clientY>=c.top&&a.clientY<=c.bottom?1:0};typeof window<"u"&&window.addEventListener("pointermove",gn);function _t(a){if(!(!t||!t.length)){He+=(1-He)*Math.min(1,1.5*a),be+=a*He;for(let c=0;c<t.length;c+=1){let p=t[c];if(!p)continue;if(Ot()){let y=c*Math.PI/2;p.setAttribute("cx",(7+Math.cos(y)*3.6).toFixed(2)),p.setAttribute("cy",(7+Math.sin(y)*3.6).toFixed(2)),p.setAttribute("r","1.05");continue}let b=1.6*be+c*Math.PI/2,g=3.6+1.6*Math.sin(2.2*be+1.3*c);p.setAttribute("cx",(7+Math.cos(b)*g).toFixed(2)),p.setAttribute("cy",(7+Math.sin(b)*g).toFixed(2)),p.setAttribute("r",(1.05+.35*Math.sin(2.2*be+1.3*c+1.6)).toFixed(2))}}}function Rt(a,c,p,b,g,y,S){a.save(),a.beginPath(),a.moveTo(c+y,p),a.arcTo(c+b,p,c+b,p+g,y),a.arcTo(c+b,p+g,c,p+g,y),a.arcTo(c,p+g,c,p,y),a.arcTo(c,p,c+b,p,y),a.closePath(),a.fillStyle=S?"rgba(255, 255, 255, 0.045)":"rgba(0, 0, 0, 0.035)",a.fill(),a.lineWidth=k,a.strokeStyle=S?"rgba(255, 255, 255, 0.08)":"rgba(0, 0, 0, 0.08)",a.stroke(),a.restore()}function yn(a,c,p,b){let g=b.width,y=b.height,S=b.getContext("2d");S.clearRect(0,0,g,y);let x=Math.max(1,Number(c)||a.naturalWidth||g),I=Math.max(1,Number(p)||a.naturalHeight||y),F=x/I;if(Math.max(x,I)<160||F<.9||F>2.6){let M=!!n(),K=12*k,G=Math.max(1,g-K*2),Ue=Math.max(1,y-K*2),ve=Math.max(x,I)<64,Ce=Math.max(ve?2*k:1,(a.naturalWidth||x)/x),We=ve?2.2*k:1.5*k,Ee=Math.min(We,Ce,G/x,Ue/I),ft=x*Ee,pt=I*Ee;if(Math.max(x,I)<160){let Ft=14*k,Nt=ft+Ft*2,qt=pt+Ft*2;Rt(S,(g-Nt)/2,(y-qt)/2,Nt,qt,12*k,M)}S.drawImage(a,(g-ft)/2,(y-pt)/2,ft,pt)}else{let M=Math.max(g/x,y/I),K=x*M,G=I*M;S.drawImage(a,(g-K)/2,Math.min(0,(y-G)*.25),K,G)}}function xn(a,c){let p=c.width,b=c.height,g=c.getContext("2d");g.clearRect(0,0,p,b);let y=!!n(),S=_n(a,p,b,10*k,8*k),x=8*k,I=4*k;for(let F=0;F<S.length;F+=1){let O=a[F],M=S[F];if(!O||!M)continue;Rt(g,M.x,M.y,M.w,M.h,x,y);let K=Math.max(1,M.w-I*2),G=Math.max(1,M.h-I*2),Ue=Math.max(1,Number(O.w)||O.img.naturalWidth||K),ve=Math.max(1,Number(O.h)||O.img.naturalHeight||G),Ce=Math.min(2.2*k,K/Ue,G/ve),We=Ue*Ce,Ee=ve*Ce;g.drawImage(O.img,M.x+(M.w-We)/2,M.y+(M.h-Ee)/2,We,Ee)}}function Dt(a,c){if(!(!a||!a.length)){if(a.length===1){let p=a[0];yn(p.img,p.w,p.h,c);return}xn(a,c)}}function bn(a,c,p){if(!f||!e)return;let b=e.width,g=e.height,y=!!n();f.clearRect(0,0,b,g);let S=m.filter(Boolean);if(S.length&&c.uFront>-.2){let I=fe((c.uFront+.1)/p);f.save(),f.beginPath(),f.arc(b/2,g/2,Math.hypot(b,g)*.55*I,0,Math.PI*2),f.clip(),Dt(S,e),f.restore()}let x=(.14+.08*Math.sin(a/350))*c.uLoad;if(x>.01){f.strokeStyle=y?\`rgba(220, 228, 240, \${x.toFixed(3)})\`:\`rgba(30, 34, 42, \${x.toFixed(3)})\`,f.lineWidth=1.5*k;let I=Math.min(b,g)*(.22+.08*Math.sin(a/420));f.beginPath(),f.arc(b/2,g/2,I,0,Math.PI*2),f.stroke()}}function Be(a){if(!v)return;let c=Math.min(100,Math.max(0,a-j));j=a;let p=c/1e3;if(A||_t(p),C!==null){let M=Math.min(1,c/120);re+=(C-re)*M,Math.abs(C-re)<.001&&(re=C)}let b=e&&e.clientWidth||(e?e.width/k:r),g=e&&e.clientHeight||(e?e.height/k:i),y=On(b,g),S=a-q,x=ye?Math.max(0,a-qe):0,I=A?Math.max(0,a-_):null,F=Ot(),O=Rn({phase:xe,ratio:C===null?null:re,elapsedMs:S,hasTex:ye,texElapsedMs:x,finishMs:I,startFront:ct,maxFront:y,reducedMotion:F});if(Pe=O.uFront,!s||!o||!u)bn(a,O,y);else{let M=Math.min(1,c/120);X.x+=(ce.x-X.x)*M,X.y+=(ce.y-X.y)*M;let K=ce.on*(A||F?0:1);X.on+=(K-X.on)*Math.min(1,c/250);let G=F?0:S/1e3;o.useProgram(l),o.uniform2f(u.uRes,e.width,e.height),o.uniform1f(u.uDpr,k),o.uniform1f(u.uRadius,Ie),o.uniform1f(u.uT,G*1.3+lt*.73),o.uniform1f(u.uSeed,lt),o.uniform1f(u.uAge,G),o.uniform1f(u.uPulse,F?0:1),o.uniform2f(u.uMouse,X.x,X.y),o.uniform1f(u.uHover,X.on),o.uniform1f(u.uLoad,O.uLoad),o.uniform1f(u.uPre,O.uPre),o.uniform1f(u.uFront,O.uFront),o.uniform1f(u.uK,O.uK),o.uniform1f(u.uHasTex,ye?1:0),o.clearColor(0,0,0,0),o.clear(o.COLOR_BUFFER_BIT),o.drawArrays(o.TRIANGLE_STRIP,0,4)}if(A&&I>=Se+Xe){v=!1,E=0;return}E=requestAnimationFrame(Be)}return{start({seed:a=0}={}){let c=performance.now();v=!0,A=!1,q=c,j=c,_=0,xe="scan",C=null,re=0,ct=null,Pe=-1,lt=Number.isFinite(Number(a))?Number(a):0,be=0,He=1,_t(0),dt(),ut(),!E&&typeof requestAnimationFrame=="function"&&(E=requestAnimationFrame(Be))},setProgress(a,c){if(xe=a||"scan",xe==="scan"||c===null||c===void 0)return;let p=fe(c);C=C===null?p:Math.max(C,p)},setImage(a,c,p,b={}){if(!a)return;let g=Number(b.total)>1,y=g?Math.max(0,Math.min(3,Math.floor(Number(b.index)||0))):0;g||(Le+=1,m=[]);let S=Le,x=new Image,I=()=>{A&&!v&&!E&&(v=!0,Be(Math.max(performance.now(),_+Se+Xe)),v=!1,E&&(cancelAnimationFrame(E),E=0))};x.onload=()=>{if(S!==Le)return;m[y]={img:x,w:c,h:p};let F=m.filter(Boolean);if(ye=F.length>0,qe||(qe=performance.now()),!s||!o||!u){I();return}dt();let O=document.createElement("canvas");O.width=Math.max(1,e.width),O.height=Math.max(1,e.height),Dt(F,O),d&&(o.deleteTexture(d),d=null),d=o.createTexture(),o.activeTexture(o.TEXTURE0),o.bindTexture(o.TEXTURE_2D,d),o.pixelStorei(o.UNPACK_FLIP_Y_WEBGL,!0),o.texImage2D(o.TEXTURE_2D,0,o.RGBA,o.RGBA,o.UNSIGNED_BYTE,O),o.texParameteri(o.TEXTURE_2D,o.TEXTURE_MIN_FILTER,o.LINEAR),o.texParameteri(o.TEXTURE_2D,o.TEXTURE_MAG_FILTER,o.LINEAR),o.texParameteri(o.TEXTURE_2D,o.TEXTURE_WRAP_S,o.CLAMP_TO_EDGE),o.texParameteri(o.TEXTURE_2D,o.TEXTURE_WRAP_T,o.CLAMP_TO_EDGE),o.useProgram(l),o.uniform1i(u.uTex,0),o.uniform1f(u.uHasTex,1),I()},x.src=a},complete(){A||(A=!0,_=performance.now(),ct=Pe>=-.08?Pe:-.08,C===null&&(xe="pack",C=1,re=1),!E&&v&&typeof requestAnimationFrame=="function"&&(j=performance.now(),E=requestAnimationFrame(Be)))},stop(){v=!1,E&&(cancelAnimationFrame(E),E=0)},clearImage(){Le+=1,ye=!1,qe=0,m=[],s&&o&&d&&(o.deleteTexture(d),d=null),s&&o&&u&&(o.useProgram(l),o.uniform1f(u.uHasTex,0))}}}function Zt(e){if(!Array.isArray(e))throw new Error("zipStore: files array required");if(e.length>65535)throw new Error(\`zipStore: too many entries (\${e.length} > 65535)\`);let t=new TextEncoder,n=[],r=[],i=new Set,o=0;for(let d of e){if(!d||typeof d.name!="string"||!d.name)throw new Error("zipStore: every entry must have a non-empty string name");if(i.has(d.name))throw new Error(\`zipStore: duplicate entry name \${JSON.stringify(d.name)}\`);i.add(d.name);let f=d.data instanceof Uint8Array?d.data:new Uint8Array(d.data);if(f.length>4294967295)throw new Error(\`zipStore: entry \${d.name} exceeds 4GB ZIP32 limit\`);let m=t.encode(d.name);if(m.length>65535)throw new Error(\`zipStore: entry name \${d.name} exceeds 65535 bytes\`);let v=qn(f),A=30+m.length;if(o+A+f.length>4294967295)throw new Error("zipStore: archive exceeds 4GB ZIP32 limit");let E=new Uint8Array(A),q=new DataView(E.buffer);q.setUint32(0,67324752,!0),q.setUint16(4,20,!0),q.setUint16(6,2048,!0),q.setUint16(8,0,!0),q.setUint16(10,0,!0),q.setUint16(12,33,!0),q.setUint32(14,v,!0),q.setUint32(18,f.length,!0),q.setUint32(22,f.length,!0),q.setUint16(26,m.length,!0),q.setUint16(28,0,!0),E.set(m,30),n.push(E,f);let j=new Uint8Array(46+m.length),_=new DataView(j.buffer);_.setUint32(0,33639248,!0),_.setUint16(4,20,!0),_.setUint16(6,20,!0),_.setUint16(8,2048,!0),_.setUint16(10,0,!0),_.setUint16(12,0,!0),_.setUint16(14,33,!0),_.setUint32(16,v,!0),_.setUint32(20,f.length,!0),_.setUint32(24,f.length,!0),_.setUint16(28,m.length,!0),_.setUint32(42,o,!0),j.set(m,46),r.push(j),o+=E.length+f.length}let s=r.reduce((d,f)=>d+f.length,0),l=new Uint8Array(22),u=new DataView(l.buffer);return u.setUint32(0,101010256,!0),u.setUint16(8,e.length,!0),u.setUint16(10,e.length,!0),u.setUint32(12,s,!0),u.setUint32(16,o,!0),new Blob([...n,...r,l],{type:"application/zip"})}var Nn=(()=>{let e=new Uint32Array(256);for(let t=0;t<256;t++){let n=t;for(let r=0;r<8;r++)n=n&1?3988292384^n>>>1:n>>>1;e[t]=n>>>0}return e})();function qn(e){let t=4294967295;for(let n=0;n<e.length;n++)t=Nn[(t^e[n])&255]^t>>>8;return(t^4294967295)>>>0}function ke(e){let t=atob(e),n=new Uint8Array(t.length);for(let r=0;r<t.length;r++)n[r]=t.charCodeAt(r);return n}var Hn=/\\(figma\\)([A-Za-z0-9+/=]+)\\(\\/figma\\)/,Ln=/\\(figmeta\\)([A-Za-z0-9+/=]+)\\(\\/figmeta\\)/,Pn=/figma\\.com\\/(?:design|file|board|slides|proto)\\/([A-Za-z0-9]{10,40})/;function Jt(e){let t=Pn.exec(String(e??""));return t?t[1]:null}function Bn(e){let t=String(e??"").split(",").map(n=>n.split("|")[0].trim()).filter(Boolean);return[...new Set(t)]}function Qt(e,{includeFig:t=!1}={}){if(!e)return{k:"ignored",why:"no-html"};let n=Hn.exec(e),r=Ln.exec(e);if(!n)return{k:"ignored",why:"no-figma"};if(!r)return{k:"ignored",why:"no-figmeta"};if(!n[1].length)return{k:"ignored",why:"empty-figma"};let i;if(t){try{i=ke(n[1])}catch{return{k:"ignored",why:"bad-figma"}}if(!i.length)return{k:"ignored",why:"empty-figma"}}let o;try{o=JSON.parse(new TextDecoder().decode(ke(r[1])))}catch{return{k:"ignored",why:"bad-figmeta"}}return{k:"copied",...t?{fig:i}:{},nodeIds:Bn(o.selectedNodeData)}}var Tt=document.getElementById("app"),Un=document.getElementById("bodyacc"),Ve=document.getElementById("queuepanel"),et=document.getElementById("queuewell"),T=document.getElementById("brows"),je=document.getElementById("scrollthumb"),N=document.getElementById("tip"),vt=document.getElementById("errwrap"),an=document.getElementById("errtxt"),L=document.getElementById("errcopy"),nt=document.getElementById("errclose"),Ze=document.getElementById("stagepanel"),Cn=document.getElementById("dotcanvas"),en=document.getElementById("orb"),Wn=document.getElementById("dockstatus"),tn=document.getElementById("statusiconslot"),Kn=document.getElementById("status"),Gn=document.getElementById("meta"),$n=document.getElementById("pinslot"),se=document.getElementById("pin"),Yn=document.getElementById("clearslot"),he=document.getElementById("qclear"),zn=document.getElementById("goslot"),P=document.getElementById("go"),Xn=document.getElementById("cancelslot"),ge=document.getElementById("cancelbtn"),Vn=document.getElementById("live"),ne=jt(Cn,{orbCircles:en?[...en.querySelectorAll("circle")]:[],getDark:()=>!document.documentElement.classList.contains("figma-light"),defaultWidth:Ye,defaultHeight:Z}),jn={"--width":R.width,"--pad-x":R.pad,"--btn":R.btn,"--stage-h":Z,"--row":$,"--row-inset":Pt,"--half-row":mt,"--list-max-h":$e,"--well-pad":de,"--gap":H,"--r-outer":Ie,"--r-inner":Bt,"--r-keycap":Ut,"--text-inset":Ct,"--icon":Ke};for(let[e,t]of Object.entries(jn))document.documentElement.style.setProperty(e,\`\${t}px\`);var rt=typeof navigator<"u"&&/mac/i.test(navigator.platform||navigator.userAgent||""),Zn=rt?"\\u2318\\u232B":"\\u2303\\u232B",cn=rt?"Meta":"Control";he&&(he.dataset.kbd=Zn);var wt=Math.max(Se+Xe+710,1400),Jn=380,Qn=300,Oe=6,eo=1400,to=600,no=20,oo=480,ro=220,nn=typeof window<"u"&&window.matchMedia?window.matchMedia("(prefers-reduced-motion: reduce)"):null,h=we,on="",z=0,pe=null,ie=0,Je=0,_e=0,me=0,J=0,rn=-1,Re=!1,w=null,Q=0,ln=0,ot=new Map,tt=null,B=new Map,ee=[];function It(){if(pe){try{URL.revokeObjectURL(pe.url)}catch(e){console.error("[plugin:revoke]",e)}pe=null}}function io(e){It(),pe=e}typeof window<"u"&&window.addEventListener("unload",It);var V=xt(),it=Ae(Me(V,V,0),0),U=null,un=0,Y=0;function W(e){parent.postMessage({pluginMessage:e},"*")}function ae(e){let t=String(e||"").trim();!t||t===on||(on=t,Vn.textContent=t)}function Mt(){let e=T.classList.contains("is-scrollable")&&T.scrollHeight>T.clientHeight+1;if(et.classList.toggle("has-scroll",e),!e){T.classList.remove("top-more","bot-more"),je.style.height="0px",je.style.transform="";return}let t=T.scrollTop>1,n=T.scrollTop+T.clientHeight<T.scrollHeight-1;T.classList.toggle("top-more",t),T.classList.toggle("bot-more",n);let r=T.clientHeight,i=Math.max(no,Math.round(r*r/T.scrollHeight)),o=Math.max(1,T.scrollHeight-r),s=Math.round(T.scrollTop/o*(r-i));je.style.height=\`\${i}px\`,je.style.transform=\`translateY(\${s}px)\`}T.addEventListener("scroll",()=>{Mt(),et.classList.contains("has-scroll")&&(et.classList.add("is-scrolling"),Je&&clearTimeout(Je),Je=setTimeout(()=>{Je=0,et.classList.remove("is-scrolling")},to))},{passive:!0});function so(e){if(N.textContent=e.dataset.tip||"",e.dataset.kbd){let t=document.createElement("kbd");t.textContent=e.dataset.kbd,N.appendChild(t)}}function De(e){if(!(e&&e.dataset?e.dataset.tip:""))return oe();so(e);let n=e.getBoundingClientRect();if(!n.width&&!n.height)return oe();let r=window.innerWidth,i=window.innerHeight,o=N.offsetWidth,s=N.offsetHeight,l=Math.max(R.pad,Math.min(r-R.pad-o,Math.round(n.left+n.width/2-o/2))),u;n.top>=s+Oe?u=Math.round(n.top-s-Oe):i-n.bottom>=s+Oe?u=Math.round(n.bottom+Oe):(l=Math.max(R.pad,Math.round(n.left-o-Oe)),u=Math.round(n.top+(n.height-s)/2)),N.style.left=\`\${l}px\`,N.style.top=\`\${u}px\`,N.classList.add("is-open"),N.setAttribute("aria-hidden","false")}function oe(){Q&&(clearTimeout(Q),Q=0),N.classList.contains("is-open")&&(ln=performance.now()),N.classList.remove("is-open"),N.setAttribute("aria-hidden","true"),w=null}function dn(e,{immediate:t=!1}={}){if(!e||!e.dataset||!e.dataset.tip||e.disabled){oe();return}if(Q&&(clearTimeout(Q),Q=0),w=e,t||N.classList.contains("is-open")||performance.now()-ln<=Qn){De(e);return}Q=setTimeout(()=>{Q=0,w===e&&!e.disabled&&De(e)},Jn)}document.addEventListener("pointerover",e=>{let t=e.target&&e.target.closest?e.target.closest("[data-tip]"):null;!t||t.disabled||w!==t&&dn(t,{immediate:!1})});document.addEventListener("pointerout",e=>{w&&w.contains(e.target)&&(!e.relatedTarget||!w.contains(e.relatedTarget))&&oe()});document.addEventListener("focusin",e=>{let t=e.target&&e.target.closest?e.target.closest("[data-tip]"):null;!t||t.disabled||t.matches&&t.matches(":focus-visible")&&dn(t,{immediate:!0})});document.addEventListener("focusout",e=>{w&&(w===e.target||w.contains(e.target))&&oe()});document.addEventListener("pointerdown",()=>{oe(),Fe()});function Fe(){me&&(clearTimeout(me),me=0),Tt.classList.remove("show-keys")}function ao(){me||Tt.classList.contains("show-keys")||(me=setTimeout(()=>{me=0,Tt.classList.add("show-keys")},ro))}window.addEventListener("blur",Fe);document.addEventListener("visibilitychange",()=>{document.hidden&&Fe()});function Qe(e,t,n,r,i){if(e.style.width=\`\${t}px\`,e.style.opacity=String(n),e.style.pointerEvents=n>.05?"auto":"none",e.style.overflow=t>=R.btn-.1?"visible":"hidden",r){let o=!!(i&&t>4);r.disabled=!o,r.tabIndex=o?0:-1}}function st(e){it=e,e.hostH!==rn&&(rn=e.hostH,W({type:"resize",height:e.hostH})),Un.style.height=\`\${e.bodyH}px\`,Ve.style.opacity=String(e.queueOpacity),Ve.style.transform=\`translateY(\${e.queueY}px)\`,Ve.style.visibility=e.queueVisible?"visible":"hidden",Ve.style.pointerEvents=e.queueOpacity>.05?"auto":"none",Ze.style.opacity=String(e.stageOpacity),Ze.style.transform=\`translateY(\${e.stageY}px)\`,Ze.style.visibility=e.stageVisible?"visible":"hidden",Ze.style.pointerEvents=e.stageOpacity>.05?"auto":"none",vt.style.height=\`\${e.errH}px\`,vt.style.opacity=String(e.errOpacity),vt.style.visibility=e.errVisible?"visible":"hidden";let t=e.errOpacity>.05&&h.k==="failed";L.disabled=!t,nt.disabled=!t,tn.style.width=\`\${e.statusIconW}px\`,tn.style.opacity=String(e.statusIconOpacity),Qe($n,e.pinW,e.pinOpacity,se,h.k!=="running"&&h.k!=="saved"),Qe(Yn,e.clearW,e.clearOpacity,he,h.k!=="running"&&h.k!=="saved"),Qe(zn,e.goW,e.goOpacity,P,h.k!=="running"),Qe(Xn,e.cancelW,e.cancelOpacity,ge,h.k==="running"),T.classList.toggle("is-scrollable",e.scrollable),Mt(),w&&(w.disabled||w.closest&&w.closest("#queuepanel")&&!e.queueVisible||w.closest&&w.closest("#errwrap")&&!t)&&oe(),!e.stageKeepAlive&&Re&&(Re=!1,ne.stop(),ne.clearImage())}function co(e,t){for(let n of Object.keys(e))if(e[n]!==t[n])return!1;return!0}function fn(e){if(Y=0,!U)return;let t=e-un,n=Ae(U,t);st(n),n.done?(V=U.to,U=null):typeof requestAnimationFrame=="function"&&(Y=requestAnimationFrame(fn))}function lo(e){let t=U?U.to:V;if(co(t,e))return;if(!!(nn&&nn.matches)||typeof requestAnimationFrame!="function"){Y&&(cancelAnimationFrame(Y),Y=0);let i=Me(e,e,0);U=i,V=e,st(Ae(i,0)),U=null;return}let r=Xt(it,V);U=Me(r,e,yt),un=performance.now(),Y||(Y=requestAnimationFrame(fn))}typeof window<"u"&&(window.__rtMotion={getTransition:()=>U,getFrame:()=>it,scrub:e=>{let t=U||Me(V,V,0);Y&&(cancelAnimationFrame(Y),Y=0);let n=Math.max(0,Math.min(1,Number(e)||0)),r=Ae(t,n*t.durationMs);return st(r),n>=1&&(V=t.to,U=null),r}});function at(e=!1){z&&(clearTimeout(z),z=0),e&&Re&&(Re=!1,ne.stop())}function pn(e=wt){z&&clearTimeout(z),z=setTimeout(()=>{z=0,h.k==="saved"&&(at(!1),te({type:"settle"}))},e)}function uo(e){let t=[...T.querySelectorAll(".qrow")],n=t.indexOf(e);return n===-1?P:t[n+1]||t[n-1]||P}function sn(e,t,n=!1){if(B.has(e)){if(n){let r=uo(t);r&&typeof r.focus=="function"&&r.focus()}B.delete(e),Ne()}}function fo(e){let t=document.createElement("div");t.className="qrow",t.tabIndex=0,t.dataset.id=e.id;let n=document.createElement("span");n.className="nm",n.textContent=e.name,n.title=e.name;let r=document.createElement("span");r.className="pgn",r.textContent=e.page||"",e.page&&(r.title=e.page);let i=document.createElement("button");i.type="button",i.className="btn btn-ghost x";let o=ge&&ge.querySelector("svg");return o&&i.appendChild(o.cloneNode(!0)),i.dataset.tip="Remove",i.dataset.kbd="\\u232B",i.setAttribute("aria-label","Remove "+e.name),i.addEventListener("click",s=>{s.stopPropagation();let l=s.detail===0;l||i.blur(),sn(t.dataset.id,t,l)}),t.addEventListener("click",()=>{W({type:"focus-node",id:t.dataset.id})}),t.addEventListener("keydown",s=>{!s.ctrlKey&&!s.metaKey&&(s.key==="Delete"||s.key==="Backspace")?(s.preventDefault(),sn(t.dataset.id,t,!0)):(s.key==="Enter"||s.key===" ")&&(s.preventDefault(),W({type:"focus-node",id:t.dataset.id}))}),t.append(n,r,i),t}function po(){let e=[...B.values()],t=T.contains(document.activeElement)&&document.activeElement.closest(".qrow")?.dataset?.id||null,n=new Map;for(let s of[...T.querySelectorAll(".qrow")])n.set(s.dataset.id,s);let r=new Set(e.map(s=>s.id));for(let[s,l]of n)r.has(s)||(l.remove(),n.delete(s));let i=null;for(let s of e){let l=n.get(s.id);if(!l)l=fo(s);else{let d=l.querySelector(".nm");d&&d.textContent!==s.name&&(d.textContent=s.name,d.title=s.name);let f=l.querySelector(".pgn"),m=s.page||"";f&&f.textContent!==m&&(f.textContent=m,m?f.title=m:f.removeAttribute("title"))}let u=i?i.nextElementSibling:T.firstElementChild;u!==l&&T.insertBefore(l,u),i=l}if(t){let s=n.get(t);s&&document.activeElement!==s&&s.focus()}let o=new Set(e.map(s=>s.page).filter(Boolean));T.classList.toggle("multi-page",o.size>1),Mt()}function mo(){if(B.size)return[...B.keys()];if(ee.length)return ee.map(e=>e.id)}function At(){let e=B.size,t=ee.filter(l=>!B.has(l.id)),n=h.k==="running"||h.k==="saved",r=e||ee.length,i=Gt(h,r),o=e>0?e===1?"1 layer":\`\${e} layers\`:ee.length>0?\`\${ee.length} selected\`:"Document",s=i.tone==="running"||i.tone==="saved"?i.verb:i.tone==="failed"?"Failed":o;if(Wn.dataset.tone=i.tone,Kn.textContent=s,Gn.textContent=i.tone==="running"||i.tone==="saved"?i.meta:"",P.dataset.tone=i.tone,P.className=i.tone==="saved"?"btn btn-sec":"btn btn-primary",P.setAttribute("aria-label",i.tone==="saved"?"Save again":i.label),P.dataset.tip=i.tone==="failed"?"Retry":i.tone==="saved"?"Save again":"Export",h.k==="failed"&&(an.textContent=i.hint||"Failed"),!n&&t.length>0){let l=t.length===1?\`Pin "\${t[0].name}" to queue\`:\`Pin \${t.length} selected layers to queue\`;se.dataset.tip="Pin",se.setAttribute("aria-label",l)}w&&N.classList.contains("is-open")&&(w===P||w===se||w===ge)&&De(w),h.k==="running"?(ne.setProgress(i.phase||"scan",i.ratio),ae(i.verb)):h.k==="saved"?ae(i.label):h.k==="failed"&&ae(i.hint||"Failed"),lo(xt({k:h.k,queueCount:e,hasFreshSel:t.length>0,hasError:h.k==="failed"}))}function Ne(){At(),po()}function te(e){let t=Kt(h,e);t!==h&&(h=t,At())}function St(){ie&&(clearTimeout(ie),ie=0),delete L.dataset.copied,L.dataset.tip="Copy"}function ho(e){_e&&(clearTimeout(_e),_e=0);let t=new Set(e),n=null;for(let r of T.querySelectorAll(".qrow")){let i=t.has(r.dataset.id);r.classList.toggle("is-dup",i),i&&!n&&(n=r)}n&&typeof n.scrollIntoView=="function"&&n.scrollIntoView({block:"nearest"}),_e=setTimeout(()=>{_e=0;for(let r of T.querySelectorAll(".qrow.is-dup"))r.classList.remove("is-dup")},oo)}function Et(e){console.error(e),St(),at(!1),te({type:"fail",error:e}),W({type:"notify",error:String(e).split(\`
\`)[0]})}function go(e){let n=[{name:"design.json",data:new TextEncoder().encode(JSON.stringify(e))}];for(let[s,l]of ot)n.push({name:s,data:l});ot.clear();let r=Zt(n),i=URL.createObjectURL(r),o="roundtrip-doc-"+new Date().toISOString().replace(/[:.]/g,"-")+".zip";return{url:i,filename:o,bytes:r.size}}function mn(e){let t=document.createElement("a");t.href=e.url,t.download=e.filename,t.rel="noopener",t.style.display="none",document.body.appendChild(t),t.click(),t.remove()}window.onmessage=e=>{let t=e.data&&e.data.pluginMessage;if(t)try{let n=Lt(t);if(n?.type==="scan-tick"){W(n);return}if(!n)return;if(n.type==="cancelled"){if(n.runId!=null&&n.runId!==J)return;at(!1),te({type:"cancel"}),ae("Export cancelled");return}if(n.type==="snapshot"){if(n.runId!=null&&n.runId!==J)return;n.b64&&(h.k==="running"||h.k==="saved")&&ne.setImage("data:image/png;base64,"+n.b64,n.width,n.height,{index:n.index,total:n.total});return}if(n.type==="image"){if(n.runId!=null&&n.runId!==J)return;h.k==="running"&&ot.set(n.path,ke(n.b64));return}if(n.type==="selection"){ee=Array.isArray(n.nodes)?n.nodes:[],At();return}if(n.type==="resolved-nodes"){let r=Array.isArray(n.nodes)?n.nodes:[];if(!r.length){W({type:"notify",text:"No matching layers found in this file"});return}let i=[];for(let o of r)B.has(o.id)&&i.push(o.id),B.set(o.id,o);Ne(),i.length&&(ho(i),ae(i.length===r.length?"Already in queue":\`Added \${r.length-i.length} layers\`));return}if(n.type==="progress"){if(n.runId!=null&&n.runId!==J)return;te({type:"progress",phase:n.phase,done:n.done,total:n.total,weightDone:n.weightDone,weightTotal:n.weightTotal});return}if(n.type!=="doc"||n.runId!=null&&n.runId!==J)return;if(!n.ok)return Et(n.error);if(h.k!=="running")return;try{let r=go(n.value);io(r),mn(r),ne.complete(),te({type:"done",bytes:r.bytes}),pn(wt)}catch(r){Et(String(r&&r.stack||r))}}catch(n){Et(String(n&&n.stack||n))}};function yo(e){if(h.k==="running")return;P.disabled=!0,z&&(clearTimeout(z),z=0),It();let t=++J;St(),ot.clear(),ne.clearImage(),Re=!0,te({type:"start"});let n=e&&e.length?[...e].sort().join(","):"document",r=tt?\`\${tt}|\${n}\`:n;ne.start({seed:Vt(r)});let i={type:"export",runId:t,nodeIds:e,fileKey:tt};e||(i.scope="document"),W(i)}P.addEventListener("click",()=>{if(!P.disabled){if(h.k==="saved"&&pe){mn(pe),pn(wt);return}yo(mo())}});se.addEventListener("click",()=>{let e=ee.filter(t=>!B.has(t.id));if(e.length){for(let t of e)B.set(t.id,t);Ne()}});he.addEventListener("click",()=>{B.size&&(B.clear(),Ne())});ge.addEventListener("click",()=>{if(h.k!=="running")return;let e=J;J+=1,W({type:"cancel",runId:e}),at(!1),te({type:"cancel"}),ae("Export cancelled")});L.addEventListener("click",async()=>{let e=String(h&&h.error||an.textContent||"");if(e)try{if(navigator.clipboard&&navigator.clipboard.writeText)await navigator.clipboard.writeText(e);else{let t=document.createElement("textarea");t.value=e,t.style.position="fixed",t.style.opacity="0",document.body.appendChild(t),t.select(),document.execCommand("copy"),t.remove()}L.dataset.copied="1",L.dataset.tip="Copied",w===L&&N.classList.contains("is-open")&&De(L),ae("Copied error to clipboard"),ie&&clearTimeout(ie),ie=setTimeout(()=>{ie=0,delete L.dataset.copied,L.dataset.tip="Copy",w===L&&N.classList.contains("is-open")&&De(L)},eo)}catch(t){console.error("[plugin:copy]",t),W({type:"notify",error:"Copy failed: "+String(t&&t.message||t)})}});nt.addEventListener("click",()=>{St(),te({type:"dismissError"})});document.addEventListener("keydown",e=>{if(e.key===cn){!e.repeat&&!e.shiftKey&&!e.altKey&&ao();return}if(Fe(),e.key==="Escape"){oe(),h.k==="running"?(e.preventDefault(),ge.click()):h.k==="failed"&&!nt.disabled&&(e.preventDefault(),nt.click());return}if(e.key==="Enter"&&h.k!=="running"&&!P.disabled){(e.ctrlKey||e.metaKey||document.activeElement===document.body||document.activeElement===P)&&(e.preventDefault(),P.click());return}if(!e.ctrlKey&&!e.metaKey&&!e.altKey&&!e.shiftKey){if(e.code==="KeyP"&&!se.disabled){e.preventDefault(),se.click();return}if(e.code==="KeyC"&&h.k==="failed"&&!L.disabled){e.preventDefault(),L.click();return}}(rt?e.metaKey:e.ctrlKey)&&!e.altKey&&!e.shiftKey&&(e.key==="Backspace"||e.key==="Delete")&&!he.disabled&&(e.preventDefault(),he.click())});document.addEventListener("keyup",e=>{(e.key===cn||(rt?!e.metaKey:!e.ctrlKey))&&Fe()});document.addEventListener("paste",e=>{if(h.k==="running")return;let t=e.clipboardData&&e.clipboardData.getData("text/html"),n=Qt(t);if(n.k!=="copied"){let r=Jt(e.clipboardData&&e.clipboardData.getData("text/plain"));if(r){e.preventDefault(),tt=r,W({type:"notify",text:"File key linked for the next export"});return}n.why!=="no-html"&&n.why!=="no-figma"&&console.error("paste ignored: "+n.why);return}e.preventDefault(),n.nodeIds.length&&W({type:"resolve-nodes",nodeIds:n.nodeIds})});st(it);Ne();})();

<\/script>
`,{width:ie.width,height:ke,title:"Figma Unity Roundtrip",themeColors:!0});var Be=0,ge=null,ne=(o,s=ge)=>s!=null?{...o,runId:s}:o,We=(o,s=!1)=>{try{figma.notify(String(o||""),s?{error:!0,timeout:Ni}:void 0)}catch(I){console.error(`[plugin:notify] ${String(I&&I.message||I)}`)}},ye=(o,s)=>{let I=String(s&&s.message||s);console.error(`[plugin:${o}] ${I}`),We(`${o}: ${I}`,!0)},rt=()=>{try{figma.ui.postMessage({type:"selection",nodes:figma.currentPage.selection.slice(0,Xt).map(o=>({id:o.id,name:o.name,page:figma.currentPage.name}))})}catch(o){ye("selection",o)}};figma.on("selectionchange",rt);figma.on("currentpagechange",rt);var Vt=jt(o=>figma.ui.postMessage(o));figma.ui.onmessage=async o=>{var H,b,he;let s;try{s=zt(o)}catch(A){ye("ipc",A);return}if(!s)return;if(s.type==="scan-tick"){Vt.resume(s.tick);return}if(s.type==="cancel"){if(s.runId!=null&&ge!=null&&s.runId!==ge)return;Be+=1;let A=(b=(H=s.runId)!=null?H:ge)!=null?b:null;ge=null,figma.ui.postMessage(ne({type:"cancelled"},A));return}if(s.type==="focus-node"){try{let A=await figma.getNodeByIdAsync(s.id);if(!A){We("Layer no longer exists in this file");return}let m=A;for(;m&&m.type!=="PAGE";)m=m.parent;m&&m!==figma.currentPage&&(typeof figma.setCurrentPageAsync=="function"?await figma.setCurrentPageAsync(m):figma.currentPage=m),figma.currentPage.selection=[A],figma.viewport.scrollAndZoomIntoView([A])}catch(A){ye("focus-node",A)}return}if(s.type==="resolve-nodes"){let A=[];for(let m of s.nodeIds.slice(0,Xt))try{let C=await figma.getNodeByIdAsync(m);if(!C)continue;let _=C;for(;_&&_.type!=="PAGE";)_=_.parent;A.push({id:C.id,name:C.name,page:_?_.name:""})}catch(C){ye(`resolve-nodes(${m})`,C)}figma.ui.postMessage({type:"resolved-nodes",nodes:A});return}if(s.type==="resize"){let A=Math.max(ke,Math.min($t,Math.round(s.height)||ke));figma.ui.resize(ie.width,A);return}if(s.type==="notify"){We(s.error||s.text,!!s.error);return}if(s.type!=="export")return;let I=++Be,w=(he=s.runId)!=null?he:null;ge=w;let O=()=>I!==Be,D={};if(s.nodeIds&&s.nodeIds.length){let A=[],m=[];for(let C of new Set(s.nodeIds)){if(O())return;try{await figma.getNodeByIdAsync(C)?A.push(C):m.push(C)}catch(_){m.push(C),ye(`export-check(${C})`,_)}}if(O())return;if(!A.length){figma.ui.postMessage(ne({type:"doc",ok:!1,error:"Every collected node has been deleted; nothing to export."},w));return}m.length&&We(`Skipped ${m.length} deleted node(s): ${m.join(", ")}`),D.nodeIds=A}if(typeof s.fileKey=="string"&&s.fileKey&&(D.fileKey=s.fileKey),(s.scope==="document"||s.scope==="page"||s.scope==="selection")&&(D.scope=s.scope),await new Promise(A=>setTimeout(A,Ci)),O())return;let G=0,se=null;try{let A=await Kt(figma,{payload:Object.keys(D).length?D:void 0,isCancelled:O,snapshotNode:Ut,yieldToHost:Vt.yieldToHost,prefetchPreviews:!0,onImage:(m,C)=>{O()||figma.ui.postMessage(ne({type:"image",path:m,b64:C},w))},onProgress:m=>{if(O())return;let C=Date.now(),_=m&&m.phase?m.phase:null,$=_!==se,U=m?m.done:0,me=m?m.total:0;!$&&U!==me&&C-G<Oi||(G=C,se=_,figma.ui.postMessage(ne({type:"progress",done:U,total:me,..._?{phase:_}:{},...m&&typeof m.weightDone=="number"?{weightDone:m.weightDone}:{},...m&&typeof m.weightTotal=="number"?{weightTotal:m.weightTotal}:{}},w)))},onSnapshot:(m,C,_,$)=>{if(!O())try{figma.ui.postMessage(ne({type:"snapshot",b64:m,width:C,height:_,...$&&typeof $.index=="number"?{index:$.index,total:$.total}:{}},w))}catch(U){ye("snapshot",U)}}});if(O())return;figma.ui.postMessage(ne({type:"doc",ok:!0,value:A},w))}catch(A){if(A&&A.cancelled){I===Be&&figma.ui.postMessage(ne({type:"cancelled"},w));return}if(O())return;figma.ui.postMessage(ne({type:"doc",ok:!1,error:String(A&&A.stack||A)},w))}};rt();})();
