import fs from 'node:fs';
for(const [file,oldName,newName]of [['rv-e2e.mjs','m5-2-r4-rv-e2e.json','m5-3-e2e.json'],['rv-legacy.mjs','m5-2-r4-legacy.json','m5-3-legacy.json'],['hotfix-scenarios.mjs','m5-2-r4-hotfix-scenarios.json','m5-3-hotfix-scenarios.json']]){
 const url=new URL('./'+file,import.meta.url),source=fs.readFileSync(url,'utf8');fs.writeFileSync(url,source.replaceAll(oldName,newName));
 fs.copyFileSync(new URL('../../logs/'+oldName,import.meta.url),new URL('../../logs/'+newName,import.meta.url));
}
const report=new URL('./m5-3-write-report.mjs',import.meta.url);let text=fs.readFileSync(report,'utf8');
text=text.replace('旧日志继承脚本仍另写 m5-2-r4-*.json 证据文件（限许可 logs 目录的旧脚本行为），最终使用 m5-3-* 包装日志；本轮未写 review/probe、线上代码/状态、用户配置或 D:/Obsidian。','三个继承场景脚本曾覆写 logs/m5-2-r4-rv-e2e.json、m5-2-r4-legacy.json、m5-2-r4-hotfix-scenarios.json，超出了本单仅可写 m5-3-* 的前缀边界。已改脚本输出并复制本轮结果为 m5-3-e2e.json / m5-3-legacy.json / m5-3-hotfix-scenarios.json；原先旧 JSON 内容没有备份，无法据当前材料恢复，须主会话知悉。最终独立证据以带哈希的 m5-3-* 日志为准。本轮未写 review/probe、线上代码/状态、用户配置或 D:/Obsidian。');
fs.writeFileSync(report,text);console.log('three inherited evidence outputs now use m5-3 prefix; overwritten old evidence cannot be restored');
