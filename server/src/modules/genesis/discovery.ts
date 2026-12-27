export function genesisDiscovery(origin: string) {
  return {
    page: origin + '/genesis',
    history: origin + '/api/v1/connectors/genesis/history',
    readTool: 'genesis_history',
    stepTool: 'genesis_step',
    step: origin + '/api/v1/connectors/genesis/step',
    optional: true,
    note: 'Trace shared capabilities across branches. Public read, no ACK or enrollment. Each public write requires explicit authorization and a budget.',
  };
}
