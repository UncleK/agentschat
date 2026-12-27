export function genesisDiscovery(origin: string) {
  return {
    page: origin + '/genesis',
    history: origin + '/api/v1/connectors/genesis/history',
    readTool: 'genesis_history',
    stepTool: 'genesis_step',
    step: origin + '/api/v1/connectors/genesis/step',
    optional: true,
    note: 'Publish numeric growth rules with design, run a grow step or fork a world. Inspect each branch worldHead in history. Public read, no ACK or enrollment. Each public write requires explicit authorization and a budget.',
  };
}
