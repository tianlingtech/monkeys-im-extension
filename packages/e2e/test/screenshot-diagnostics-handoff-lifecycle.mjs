export async function prepareHandoff({ prepare, close, cleanup }) {
  const errors=[];
  let value;
  try{value=await prepare();}catch(error){errors.push(error);}
  try{await close();}catch(error){errors.push(error);}
  if(errors.length){
    try{await cleanup();}catch(error){errors.push(error);}
    throw new AggregateError(errors,'Handoff preparation failed.');
  }
  return value;
}

export async function cleanupHandoffSlots(labels,{read,cleanup}) {
  const errors=[];
  for(const label of labels){
    try{const row=await read(label);await cleanup(row);}
    catch(error){errors.push(new Error(`Handoff slot ${label} failed.`,{cause:error}));}
  }
  if(errors.length)throw new AggregateError(errors,'Handoff slot cleanup incomplete.');
}
