// Transport-only format. An unrecognized packet is sent unchanged.
// The official/manual packet and its rules hash are not rewritten.
export function cacheReadyPacket(text: string, chess: boolean): string {
  const opening = '=== AI ARENA / CHAT PROTOCOL v1.2 ===\n';
  if (!text.startsWith(opening)) return text;
  const rulesStart=text.indexOf('\n[RULES]\n');
  const rulesEnd=text.indexOf('\n[/RULES]',rulesStart);
  if(rulesStart<opening.length || rulesEnd<=rulesStart) return text;
  const footerEnd=text.indexOf('\n=== END ===');
  if(footerEnd<0) return text;
  const rulesBlock=text.slice(rulesStart,rulesEnd+'\n[/RULES]'.length);
  const header=text.slice(opening.length,rulesStart);
  const rest=text.slice(rulesEnd+'\n[/RULES]'.length);
  const instructionStart=rest.indexOf('\nВерни DECISION_ID без изменений.');
  const finishedAt=rest.indexOf('\n=== END ===');
  if(instructionStart<0||finishedAt<=instructionStart) return text;
  const instructions=rest.slice(instructionStart,finishedAt);
  const dynamic=rest.slice(0,instructionStart).trimEnd()+rest.slice(finishedAt);
  let optimized=opening.trimEnd()+rulesBlock+instructions+'\n\n'+header.trimEnd()+dynamic;
  if(!chess) return optimized;
  // Preserve order, discriminator and explicit promotions. For ordinary
  // moves omission is semantically identical to null (validator is nullish).
  const startMarker='\n[LEGAL_ACTIONS]\n';
  const endMarker='\n[/LEGAL_ACTIONS]';
  const start=optimized.indexOf(startMarker)+startMarker.length;
  const end=optimized.indexOf(endMarker,start);
  if(start<startMarker.length||end<start) return optimized;
  try {
    const legal=JSON.parse(optimized.slice(start,end)) as {choices?: {type?:string;promotion?:unknown}[]};
    if(!Array.isArray(legal.choices)) return optimized;
    for (const choice of legal.choices) if(choice.type==='move'&&choice.promotion===null) delete choice.promotion;
    optimized=optimized.slice(0,start)+JSON.stringify(legal)+optimized.slice(end);
  } catch { /* unfamiliar packet: original legal section remains intact */ }
  return optimized;
}
