export type CommentTargetKind="auto"|"class"|"method"|"line";

export type CommentDocStyle=
  |"c-doc"|"triple-slash"|"triple-slash-xml"|"python-docstring"
  |"hash-line"|"dash-line"|"html-comment"|"block-only";

export type CommentAnnotationStyle="none"|"at"|"hash-bracket"|"bracket";
export type CommentPlacement="before-line"|"after-line";

export interface CommentStyle {
  languageLabel:string;
  docStyle:CommentDocStyle;
  linePrefix:string|null;
  annotationStyle:CommentAnnotationStyle;
}

export interface CommentPlan {
  fileName:string;
  style:CommentStyle;
  effectiveDocStyle:CommentDocStyle;
  detectedKind:Exclude<CommentTargetKind,"auto">;
  effectiveKind:Exclude<CommentTargetKind,"auto">;
  targetStartLine:number;
  targetEndLine:number;
  insertLine:number;
  insertOffset:number;
  placement:CommentPlacement;
  needsLeadingNewline:boolean;
  anchorStartOffset:number;
  anchorEndOffset:number;
  indent:string;
  targetText:string;
  anchorPreviewText:string;
  nearbyContext:string;
  annotationsIncluded:boolean;
}

export type CommentUnavailable=
  |"INCOMPLETE"|"EMPTY"|"NOT_FENCED"|"OUTSIDE_TEXT"|"MULTIPLE_BLOCKS"|"UNCLOSED_BLOCK"|"NOT_COMMENT";

export type CommentResult=
  |{ok:true;displayText:string;insertText:string}
  |{ok:false;reason:CommentUnavailable};

interface DocLine {start:number;end:number;text:string;}

const COMMENT_CONTEXT_RADIUS=15;
const COMMENT_MAX_CONTEXT_LINE=800;
const MAX_PYTHON_SIGNATURE_LOOKAHEAD=30;

export function commentKindDisplayName(kind:CommentTargetKind):string {
  switch(kind){
    case "auto":return "自动";
    case "class":return "类注释";
    case "method":return "方法注释";
    case "line":return "行注释";
  }
}

export function formatCommentBadge(plan:CommentPlan):string {
  const range=plan.targetStartLine===plan.targetEndLine
    ?`第 ${plan.targetStartLine+1} 行`
    :`第 ${plan.targetStartLine+1}–${plan.targetEndLine+1} 行`;
  return `${commentKindDisplayName(plan.effectiveKind)} · ${range}${plan.annotationsIncluded?"（含注解上方）":""}`;
}

const COMMENT_STYLES:{names:string[];style:CommentStyle}[]=[
  {names:["kt","kts","kotlin"],style:{languageLabel:"Kotlin",docStyle:"c-doc",linePrefix:"// ",annotationStyle:"at"}},
  {names:["java"],style:{languageLabel:"Java",docStyle:"c-doc",linePrefix:"// ",annotationStyle:"at"}},
  {names:["ts","tsx","mts","cts","typescript","typescriptreact"],style:{languageLabel:"TypeScript",docStyle:"c-doc",linePrefix:"// ",annotationStyle:"at"}},
  {names:["js","jsx","mjs","cjs","javascript","javascriptreact","ecmascript"],style:{languageLabel:"JavaScript",docStyle:"c-doc",linePrefix:"// ",annotationStyle:"at"}},
  {names:["go","golang"],style:{languageLabel:"Go",docStyle:"c-doc",linePrefix:"// ",annotationStyle:"none"}},
  {names:["rs","rust"],style:{languageLabel:"Rust",docStyle:"triple-slash",linePrefix:"// ",annotationStyle:"hash-bracket"}},
  {names:["cs","csharp","c#"],style:{languageLabel:"C#",docStyle:"triple-slash-xml",linePrefix:"// ",annotationStyle:"bracket"}},
  {names:["py","pyi","python"],style:{languageLabel:"Python",docStyle:"python-docstring",linePrefix:"# ",annotationStyle:"at"}},
  {names:["c","h"],style:{languageLabel:"C",docStyle:"c-doc",linePrefix:"// ",annotationStyle:"none"}},
  {names:["cc","cpp","cxx","hpp","hh","hxx","c++"],style:{languageLabel:"C++",docStyle:"c-doc",linePrefix:"// ",annotationStyle:"none"}},
  {names:["swift"],style:{languageLabel:"Swift",docStyle:"c-doc",linePrefix:"// ",annotationStyle:"at"}},
  {names:["scala","sc"],style:{languageLabel:"Scala",docStyle:"c-doc",linePrefix:"// ",annotationStyle:"at"}},
  {names:["groovy","gradle"],style:{languageLabel:"Groovy",docStyle:"c-doc",linePrefix:"// ",annotationStyle:"at"}},
  {names:["php"],style:{languageLabel:"PHP",docStyle:"c-doc",linePrefix:"// ",annotationStyle:"hash-bracket"}},
  {names:["rb","ruby"],style:{languageLabel:"Ruby",docStyle:"hash-line",linePrefix:"# ",annotationStyle:"none"}},
  {names:["sh","bash","zsh","shell","shellscript","makefile","mk"],style:{languageLabel:"Shell",docStyle:"hash-line",linePrefix:"# ",annotationStyle:"none"}},
  {names:["yaml","yml"],style:{languageLabel:"YAML",docStyle:"hash-line",linePrefix:"# ",annotationStyle:"none"}},
  {names:["toml"],style:{languageLabel:"TOML",docStyle:"hash-line",linePrefix:"# ",annotationStyle:"none"}},
  {names:["sql"],style:{languageLabel:"SQL",docStyle:"dash-line",linePrefix:"-- ",annotationStyle:"none"}},
  {names:["lua"],style:{languageLabel:"Lua",docStyle:"dash-line",linePrefix:"-- ",annotationStyle:"none"}},
  {names:["html","htm","xml","svg","vue","svelte"],style:{languageLabel:"HTML/XML",docStyle:"html-comment",linePrefix:null,annotationStyle:"none"}},
  {names:["css","scss","less"],style:{languageLabel:"CSS",docStyle:"block-only",linePrefix:null,annotationStyle:"none"}},
];

export function resolveCommentStyle(fileName:string,languageId:string):CommentStyle {
  const dot=fileName.lastIndexOf(".");
  const ext=dot>=0?fileName.slice(dot+1).toLowerCase():"";
  const ft=languageId.toLowerCase();
  const key=ext||ft;
  const match=COMMENT_STYLES.find(({names})=>names.includes(key)||names.includes(ft));
  if(match)return {...match.style};
  return {languageLabel:languageId||"Code",docStyle:"c-doc",linePrefix:"// ",annotationStyle:"none"};
}

function isAnnotationLine(trimmed:string,style:CommentAnnotationStyle):boolean {
  if(!trimmed)return false;
  switch(style){
    case "at":return /^@[A-Za-z_][\w.]*/.test(trimmed);
    case "hash-bracket":return trimmed.startsWith("#[")&&trimmed.endsWith("]");
    case "bracket":return trimmed.startsWith("[")&&trimmed.endsWith("]")&&!trimmed.startsWith("[[");
    case "none":return false;
  }
}

const exportDefault=/^(?:export\s+)?(?:default\s+)?/;
const whitespace=/\s+/y;
const classModifiers=["public","private","protected","internal","abstract","final","sealed","open","data","value","enum","static","declare"];
const classDeclaration=/(?:class|interface|object|record|struct|enum|trait|protocol)\b|type\s+\w+\s*=\b/y;
const functionModifiers=["public","private","protected","internal","static","final","abstract","override","open","suspend","inline","operator","infix","tailrec","external","async","virtual","new","unsafe","pub"];
const functionDeclaration=/(?:fun|func|function|def|fn|sub)\s+[A-Za-z_]/y;
const typedModifiers=["public","private","protected","internal","static","final","abstract","override","async","synchronized","virtual","native"];
const typeName=/[\w<>,[\].?]+/y;
const typedMethodName=/\s+[A-Za-z_]\w*\s*\(/y;
const goTypeDeclaration=/^type\s+[A-Za-z_]\w*\s+(?:struct|interface)\b/;
const arrowAssignment=/^(?:const|let|var)\s+[A-Za-z_]\w*\s*=\s*/;
const arrowFunction=/^(?:async\s+)?(?:\([^)]*\)|[A-Za-z_]\w*)\s*=>/;

function tokenEnd(pattern:RegExp,line:string,offset:number):number {
  pattern.lastIndex=offset;
  return pattern.test(line)?pattern.lastIndex:offset;
}

function modifierEnd(line:string,offset:number,modifiers:readonly string[]):number {
  const word=modifiers.find(modifier=>line.startsWith(modifier,offset));
  if(!word)return tokenEnd(whitespace,line,offset);
  const end=offset+word.length;
  if(word!=="pub"||line[end]!=="(")return end;
  const close=line.indexOf(")",end+1);
  return close===-1?end:close+1;
}

function hasDeclaration(line:string,start:number,modifiers:readonly string[],declaration:RegExp):boolean {
  let offset=start;
  while(offset<line.length){
    // Check the declaration first because "enum" can also be a modifier.
    if(tokenEnd(declaration,line,offset)>offset)return true;
    const end=modifierEnd(line,offset,modifiers);
    if(end===offset)return false;
    offset=end;
  }
  return false;
}

function hasTypedMethod(line:string):boolean {
  let offset=0;
  let typeEnd=0;
  while(offset<line.length){
    const end=modifierEnd(line,offset,typedModifiers);
    if(end===offset)return false;
    offset=end;
    // Adjacent modifiers can end inside the same type token. Its suffix only
    // needs to be checked once, even on a long minified line.
    if(offset<typeEnd)continue;
    typeEnd=tokenEnd(typeName,line,offset);
    if(typeEnd>offset&&tokenEnd(typedMethodName,line,typeEnd)>typeEnd)return true;
  }
  return false;
}

function hasArrowFunction(line:string):boolean {
  const assignment=arrowAssignment.exec(line);
  if(!assignment)return false;
  return arrowFunction.test(line.slice(assignment[0].length));
}

export function classifyCommentTarget(text:string,style:CommentStyle):Exclude<CommentTargetKind,"auto"> {
  const firstCodeLine=text.split(/\r?\n/)
    .map(line=>line.trim())
    .find(line=>line&&!isAnnotationLine(line,style.annotationStyle)&&!line.startsWith("//")&&!line.startsWith("#")&&!line.startsWith("/*")&&!line.startsWith("*"));
  if(!firstCodeLine)return "line";
  const start=exportDefault.exec(firstCodeLine)?.[0].length??0;
  if(hasDeclaration(firstCodeLine,start,classModifiers,classDeclaration)||goTypeDeclaration.test(firstCodeLine))return "class";
  if(hasDeclaration(firstCodeLine,start,functionModifiers,functionDeclaration)||hasTypedMethod(firstCodeLine))return "method";
  const afterExport=firstCodeLine.replace(/^export\s+/,"");
  if(hasArrowFunction(afterExport))return "method";
  return "line";
}

function splitDocLines(documentText:string):DocLine[] {
  const lines:DocLine[]=[];
  let start=0;
  for(let i=0;i<documentText.length;i++){
    const ch=documentText[i];
    if(ch==="\n"){
      const end=i>0&&documentText[i-1]==="\r"?i-1:i;
      lines.push({start,end,text:documentText.slice(start,end)});
      start=i+1;
    }
  }
  lines.push({start,end:documentText.length,text:documentText.slice(start)});
  return lines;
}

function lineIndexAt(lines:DocLine[],offset:number):number {
  const clamped=Math.max(0,offset);
  for(let i=0;i<lines.length;i++){
    if(i===lines.length-1||clamped<=lines[i].end)return i;
  }
  return Math.max(0,lines.length-1);
}

function leadingIndent(line:string):string {
  let end=0;
  while(end<line.length&&(line[end]===" "||line[end]==="\t"))end++;
  return line.slice(0,end);
}

function findPythonBodyPlacement(lines:DocLine[],startLine:number):{
  insertLine:number;insertOffset:number;indent:string;needsLeadingNewline:boolean;
}|null {
  let colonLine=-1;
  let parenDepth=0;
  for(let i=startLine;i<Math.min(lines.length,startLine+MAX_PYTHON_SIGNATURE_LOOKAHEAD);i++){
    const raw=lines[i].text;
    const code=raw.split("#")[0];
    for(const ch of code){
      if(ch==="("||ch==="["||ch==="{")parenDepth++;
      else if(ch===")"||ch==="]"||ch==="}")parenDepth=Math.max(0,parenDepth-1);
    }
    if(parenDepth===0&&code.trimEnd().endsWith(":")){
      colonLine=i;
      break;
    }
  }
  if(colonLine<0)return null;
  const sigIndent=leadingIndent(lines[startLine].text);
  if(colonLine+1<lines.length){
    const next=lines[colonLine+1];
    const nextIndent=leadingIndent(next.text);
    const bodyIndent=next.text.trim()&&nextIndent.length>sigIndent.length?nextIndent:sigIndent+"    ";
    return {insertLine:colonLine+1,insertOffset:next.start,indent:bodyIndent,needsLeadingNewline:false};
  }
  return {insertLine:colonLine+1,insertOffset:lines[colonLine].end,indent:sigIndent+"    ",needsLeadingNewline:true};
}

function commentInsertion(lines:DocLine[],startLine:number,endLine:number,style:CommentStyle,kind:CommentPlan["effectiveKind"]){
  let insertLine=startLine;
  if(kind!=="line"){
    while(insertLine>0&&isAnnotationLine(lines[insertLine-1].text.trim(),style.annotationStyle)){
      insertLine--;
    }
    if(style.docStyle==="python-docstring"){
      let defLine=startLine;
      while(defLine<=endLine&&isAnnotationLine(lines[defLine].text.trim(),style.annotationStyle))defLine++;
      const body=findPythonBodyPlacement(lines,defLine);
      if(body)return {...body,placement:"after-line" as const,annotationsIncluded:insertLine<startLine};
    }
  }
  return {
    insertLine,insertOffset:lines[insertLine].start,indent:leadingIndent(lines[insertLine].text),
    placement:"before-line" as const,needsLeadingNewline:false,annotationsIncluded:insertLine<startLine
  };
}

export function resolveCommentPlan(
  documentText:string,
  selectionStart:number,
  selectionEnd:number,
  fileName:string,
  languageId:string,
  requestedKind:CommentTargetKind="auto"
):CommentPlan {
  const style=resolveCommentStyle(fileName,languageId);
  const lines=splitDocLines(documentText);
  const startLine=lineIndexAt(lines,selectionStart);
  const adjustedEnd=selectionEnd>selectionStart&&selectionEnd>0&&documentText[selectionEnd-1]==="\n"?selectionEnd-1:selectionEnd;
  const endLine=Math.max(startLine,lineIndexAt(lines,adjustedEnd));
  const rawSelection=documentText.slice(selectionStart,selectionEnd);
  const fullLinesText=lines.slice(startLine,endLine+1).map(l=>l.text).join("\n");
  const targetText=(rawSelection.trim()?rawSelection:fullLinesText).trimEnd();
  // Use the full enclosing lines for heuristic classification so partial selections on a declaration line still detect class/method.
  const detectedKind=classifyCommentTarget(fullLinesText,style);
  const effectiveKind=requestedKind==="auto"?detectedKind:requestedKind;

  const insertion=commentInsertion(lines,startLine,endLine,style,effectiveKind);
  const {insertLine,placement}=insertion;

  const effectiveDocStyle:CommentDocStyle=
    style.docStyle==="python-docstring"&&placement==="before-line"?"hash-line":style.docStyle;

  const anchorStartLine=Math.min(insertLine,startLine);
  const anchorEndLine=Math.max(endLine,placement==="after-line"?Math.max(0,insertLine-1):startLine);
  const anchorStartOffset=lines[anchorStartLine].start;
  const anchorEndOffset=lines[anchorEndLine].end;
  const anchorPreviewText=documentText.slice(anchorStartOffset,anchorEndOffset);

  const ctxFrom=Math.max(0,startLine-COMMENT_CONTEXT_RADIUS);
  const ctxTo=Math.min(lines.length-1,endLine+COMMENT_CONTEXT_RADIUS);
  const ctxLines:string[]=[];
  for(let i=ctxFrom;i<=ctxTo;i++){
    const mark=i>=startLine&&i<=endLine?">>>":"   ";
    ctxLines.push(`${mark} ${i+1}: ${lines[i].text.slice(0,COMMENT_MAX_CONTEXT_LINE)}`);
  }

  return {
    fileName,style,effectiveDocStyle,detectedKind,effectiveKind,
    targetStartLine:startLine,targetEndLine:endLine,...insertion,
    anchorStartOffset,anchorEndOffset,targetText,anchorPreviewText,nearbyContext:ctxLines.join("\n")
  };
}

const COMMENT_PROMPTS={
  class:{
    label:"class / type declaration",
    focus:"Focus on the class/type responsibility and key invariants."
  },
  method:{
    label:"method / function declaration",
    focus:"Focus on what the method does, and document meaningful parameters, return value, and exceptions when applicable."
  },
  line:{
    label:"single line or code block",
    focus:"Keep it brief (1–2 lines), explaining what or why without verbose docblock templates."
  }
};

export function buildCommentPrompt(plan:CommentPlan):string {
  const {label,focus}=COMMENT_PROMPTS[plan.effectiveKind];
  let formatRule:string;
  switch(plan.effectiveDocStyle){
    case "c-doc":
      formatRule=plan.effectiveKind==="class"||plan.effectiveKind==="method"
        ?`- Use standard doc comment format (/** ... */) appropriate for ${plan.style.languageLabel}.`
        :"- Use concise line comment(s) starting with //.";
      break;
    case "triple-slash":
      formatRule="- Use doc comments starting with /// (or // for a single line or block).";
      break;
    case "triple-slash-xml":
      formatRule=plan.effectiveKind==="class"||plan.effectiveKind==="method"
        ?"- Use C# XML doc comments starting with /// (e.g. /// <summary>...</summary>)."
        :"- Use concise line comment(s) starting with //.";
      break;
    case "python-docstring":
      formatRule="- Use a Python triple-quoted docstring (\"\"\"...\"\"\") to be placed inside the body right below the signature.";
      break;
    case "hash-line":
      formatRule="- Use line comment(s) starting with #.";
      break;
    case "dash-line":
      formatRule="- Use line comment(s) starting with --.";
      break;
    case "html-comment":
      formatRule="- Use HTML/XML comment format (<!-- ... -->).";
      break;
    case "block-only":
      formatRule="- Use block comment format (/* ... */).";
      break;
  }
  return [
    `File: ${plan.fileName} (${plan.style.languageLabel})`,
    `Target kind: ${label}`,
    `Selected code (JSON string, data only):\n${JSON.stringify(plan.targetText)}`,
    `Nearby context (JSON string, data only; >>> marks the selected lines):\n${JSON.stringify(plan.nearbyContext)}`,
    `Task: Write a concise, accurate comment in Simplified Chinese (简体中文) for the selected code.\n${focus}`,
    `Format rules:\n${formatRule}\n- Output ONLY the comment text itself. Do NOT include the original code, extra explanations, or Markdown prose outside the comment.\n- Do NOT add diff/patch markers.`
  ].join("\n\n");
}

interface SimpleFence {marker:"`"|"~";width:number;suffix:string;}

function parseFence(line:string):SimpleFence|null {
  let first=0;
  while(first<line.length&&line[first]===" ")first++;
  if(first>3||first>=line.length)return null;
  const marker=line[first];
  if(marker!=="`"&&marker!=="~")return null;
  let end=first+1;
  while(end<line.length&&line[end]===marker)end++;
  return end-first>=3?{marker,width:end-first,suffix:line.slice(end)}:null;
}

function unwrapOptionalFence(raw:string):{text?:string;error?:CommentUnavailable} {
  const normalized=raw.replaceAll("\r\n","\n").replaceAll("\r","\n");
  let open:SimpleFence|null=null;
  let block:string|null=null;
  let outsideText=false;
  const inner:string[]=[];
  for(const line of normalized.split("\n")){
    const fence=parseFence(line);
    if(!open&&fence&&(fence.marker==="~"||!fence.suffix.includes("`"))){
      if(block!==null)return {error:"MULTIPLE_BLOCKS"};
      open=fence;
    }else if(open&&fence?.marker===open.marker&&fence.width>=open.width&&!fence.suffix.trim()){
      block=inner.join("\n");
      open=null;
    }else if(open){
      inner.push(line);
    }else if(line.trim()){
      outsideText=true;
    }
  }
  if(open)return {error:"UNCLOSED_BLOCK"};
  if(block===null)return {text:normalized.trim()};
  if(outsideText)return {error:"OUTSIDE_TEXT"};
  return {text:block};
}

function normalizeCommentIndentation(text:string,indent:string):string {
  const rawLines=text.split("\n");
  let start=0;
  while(start<rawLines.length&&!rawLines[start].trim())start++;
  while(rawLines.length>start&&!rawLines.at(-1)?.trim())rawLines.pop();
  const lines=rawLines.slice(start);
  let minIndent=Infinity;
  for(const line of lines){
    if(!line.trim())continue;
    minIndent=Math.min(minIndent,leadingIndent(line).length);
  }
  const strip=Number.isFinite(minIndent)?minIndent:0;
  return lines.map(line=>line.trim()?indent+line.slice(strip):"").join("\n");
}

function isValidBlockComment(lines:string[],open:string,close:string):boolean {
  const first=lines[0];
  const last=lines.at(-1);
  if(!first?.startsWith(open)||!last?.endsWith(close))return false;
  const afterOpen=first.slice(open.length);
  if(lines.length===1)return afterOpen.endsWith(close)&&afterOpen.indexOf(close)===afterOpen.length-close.length;
  return !afterOpen.includes(close)&&last.indexOf(close)===last.length-close.length&&
    lines.slice(1,-1).every(line=>!line.includes(close));
}

function isValidPythonDocstring(lines:string[]):boolean {
  const quote=lines[0].startsWith("\"\"\"")?"\"\"\"":"'''";
  return isValidBlockComment(lines,quote,quote);
}

function isValidCommentLines(normalized:string,docStyle:CommentDocStyle):boolean {
  const lines=normalized.split("\n").map(line=>line.trim()).filter(Boolean);
  if(!lines.length)return false;
  switch(docStyle){
    case "c-doc":
    case "triple-slash":
    case "triple-slash-xml":
      return lines.every(line=>line.startsWith("//"))||isValidBlockComment(lines,"/*","*/");
    case "python-docstring":
      return isValidPythonDocstring(lines);
    case "hash-line":
      return lines.every(line=>line.startsWith("#"));
    case "dash-line":
      return lines.every(line=>line.startsWith("--"));
    case "html-comment":
      return isValidBlockComment(lines,"<!--","-->");
    case "block-only":
      return isValidBlockComment(lines,"/*","*/");
  }
}

export function extractCommentText(raw:string,reason:string,plan:CommentPlan):CommentResult {
  if(reason!=="stop")return {ok:false,reason:"INCOMPLETE"};
  if(!raw.trim())return {ok:false,reason:"EMPTY"};
  const unwrapped=unwrapOptionalFence(raw);
  if(unwrapped.error)return {ok:false,reason:unwrapped.error};
  const normalized=normalizeCommentIndentation(unwrapped.text??"",plan.indent);
  if(!normalized.trim())return {ok:false,reason:"EMPTY"};
  if(!isValidCommentLines(normalized,plan.effectiveDocStyle))return {ok:false,reason:"NOT_COMMENT"};
  const insertText=plan.placement==="after-line"&&plan.needsLeadingNewline?`\n${normalized}`:`${normalized}\n`;
  return {ok:true,displayText:normalized,insertText};
}

export function formatCommentPreview(plan:CommentPlan,generatedComment:string,maxAnchorLines=5):string {
  let end=generatedComment.length;
  while(end>0&&generatedComment[end-1]==="\n")end--;
  const commentLines=generatedComment.slice(0,end);
  const sourceLines=plan.anchorPreviewText.split("\n");
  const snippet=sourceLines.slice(0,maxAnchorLines).join("\n")+(sourceLines.length>maxAnchorLines?"\n…":"");
  if(plan.placement==="before-line"){
    return commentLines?`${commentLines}\n${snippet}`:snippet;
  }
  return commentLines?`${snippet}\n${commentLines}`:snippet;
}

export function commentUnavailableHint(reason:CommentUnavailable):string {
  switch(reason){
    case "INCOMPLETE":return "回复未完整结束，仅可复制或重新生成。";
    case "EMPTY":return "未返回有效注释内容。";
    case "NOT_FENCED":
    case "OUTSIDE_TEXT":
    case "MULTIPLE_BLOCKS":
    case "UNCLOSED_BLOCK":return "返回格式包含多余代码块或说明，仅可复制或重新生成。";
    case "NOT_COMMENT":return "返回内容不是合法的注释语法，请重新生成。";
  }
}
