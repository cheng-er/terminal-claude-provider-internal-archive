import {downgrade,args} from './upgrade-lib.mjs';
console.log(JSON.stringify(downgrade(args()),null,2));
