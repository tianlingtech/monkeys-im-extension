export function wrapperSource(nodePath, zodUrl) {
  return `#!${nodePath}
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,appendFileSync,realpathSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {z} from ${JSON.stringify(zodUrl)};
const root=dirname(fileURLToPath(import.meta.url));
try {
const absolute=z.string().startsWith('/');
const config=z.object({ownerToken:z.uuid(),tempRoot:absolute,chromePath:absolute,
  profileDirectory:absolute,registryDirectory:absolute,fixedFlags:z.array(z.string()),
  ownerStateFile:absolute,launchPidFile:absolute,argvLog:absolute}).strict()
  .parse(JSON.parse(readFileSync(join(root,'launch-runtime.json'),'utf8')));
assert.equal(realpathSync(config.tempRoot),realpathSync(root));
assert.equal(readFileSync(join(root,'.mie-e2e-owner'),'utf8').trim(),config.ownerToken);
const current=JSON.parse(readFileSync(config.ownerStateFile,'utf8'));
assert.equal(current.ownerToken,config.ownerToken);
assert.equal(current.tempRoot,config.tempRoot);
assert.equal(current.profileDirectory,config.profileDirectory);
assert.equal(current.chromePath,config.chromePath);
const argv=z.tuple([z.literal('--user-data-dir='+config.profileDirectory),
  z.literal('--profile-directory=Default'),z.literal('about:blank')])
  .parse(process.argv.slice(2));
const record={pid:process.pid,ownerToken:config.ownerToken,at:Date.now(),argv,
  executable:config.chromePath,fixedFlags:config.fixedFlags};
appendFileSync(config.argvLog,JSON.stringify(record)+'\\n',{mode:0o600});
writeFileSync(config.launchPidFile,JSON.stringify(record),{mode:0o600});
assert.equal(typeof process.execve,'function');
process.execve(config.chromePath,[config.chromePath,...config.fixedFlags,...argv],
  {...process.env,HOME:join(config.tempRoot,'home'),TMPDIR:join(config.tempRoot,'tmp'),
    MIE_PROFILE_REGISTRY_DIR:config.registryDirectory});
throw new Error('execve unexpectedly returned');
} catch (error) {
  const diagnostic={pid:process.pid,at:Date.now(),moduleRoot:root,
    argv:process.argv.slice(2),error:{name:error?.name??'Error',
      message:String(error?.message??error).slice(0,4000),
      stack:String(error?.stack??error).slice(0,12000)}};
  try {writeFileSync(join(root,'launch-wrapper-error.json'),JSON.stringify(diagnostic),
    {mode:0o600});}
  catch (writeError) {process.stderr.write('Wrapper diagnostic write failed: '+
    String(writeError)+'\\n');}
  process.stderr.write(JSON.stringify(diagnostic)+'\\n');
  process.exitCode=1;
}
`;
}
