import { Children, isValidElement, useState, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeHighlight from "rehype-highlight";

function codeText(node:ReactNode):string {
  return Children.toArray(node).map(child=>typeof child==="string"||typeof child==="number"?String(child):
    isValidElement<{children?:ReactNode}>(child)?codeText(child.props.children):"").join("");
}
function CodeBlock({children,onCopy}:{children:ReactNode;onCopy:(text:string)=>Promise<unknown>}) {
  const [status,setStatus]=useState("");
  return <div className="code-block">
    <div className="code-toolbar"><span>CODE</span><button type="button" aria-label="复制代码" onClick={async()=>{
      try{await onCopy(codeText(children));setStatus("已复制");}catch{setStatus("复制失败");}
    }}>复制代码</button><span role="status">{status}</span></div>
    <pre>{children}</pre>
  </div>;
}
export function MarkdownMessage({text,onCopy}:{text:string;onCopy:(text:string)=>Promise<unknown>}) {
  return <div className="markdown">
    <ReactMarkdown skipHtml remarkPlugins={[remarkGfm]} rehypePlugins={[[rehypeHighlight,{detect:false}]]}
      urlTransform={()=>""}
      components={{
        a:({children})=><span className="inactive-link">{children}</span>,
        img:({alt})=><span className="image-placeholder">[图片已阻止{alt?`：${alt}`:""}]</span>,
        pre:({children})=><CodeBlock onCopy={onCopy}>{children}</CodeBlock>
      }}>{text}</ReactMarkdown>
  </div>;
}
