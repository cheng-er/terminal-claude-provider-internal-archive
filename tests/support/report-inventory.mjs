import fs from 'node:fs';
import path from 'node:path';
import {mRoot} from './snapshot.mjs';
import {readJson} from './manifest.mjs';
const data=readJson(path.join(mRoot,'logs/s1t-existing-temporary-directories.json')),file=path.join(mRoot,'M5-4-S1-T-实施报告.md');
const table=['| 前缀 | 个数 | 字节 | 最近修改（UTC） | 创建来源（盘点时行号） |','|---|---:|---:|---|---|',...data.groups.map(g=>`| ${g.prefix} | ${g.count} | ${g.bytes.toLocaleString('en-US')} | ${g.latestModified} | ${g.possibleCreators.join('；')} |`)];
let text=fs.readFileSync(file,'utf8'),start=text.indexOf('| 前缀 |'),end=text.indexOf('所有前缀的个数',start);if(start<0||end<0)throw Error('Report inventory anchors missing');text=text.slice(0,start)+table.join('\n')+'\n\n'+text.slice(end);fs.writeFileSync(file,text);console.log(JSON.stringify({file,prefixes:data.groups.length,creatorLocations:data.creators.length}));
