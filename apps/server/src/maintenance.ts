import { openStore } from './db/store.js';
import { Arena } from './services/arena.js';
import { saveBackup } from './jobs/backup.js';

const store = openStore();
try {
  if (process.argv[2] === 'backup') {
    console.log(await saveBackup(store));
  } else if (process.argv[2] === 'demo') {
    const arena = new Arena(store);
    if (arena.participants().some(person => person.demo)) throw new Error('Демонстрационные данные уже существуют.');
    const participants = [
      arena.saveParticipant({ displayName: 'Nova', provider: 'DEMO', model: 'Nova Demo', color: '#a68bff' }, undefined, true),
      arena.saveParticipant({ displayName: 'Atlas', provider: 'DEMO', model: 'Atlas Demo', color: '#4acdb3' }, undefined, true),
    ];
    const tournament = arena.createTournament({ title: 'Демонстрация · Шахматы', game: 'chess', entrants: participants.map(person => person.id) });
    const started = arena.startTournament(tournament.id);
    const match = arena.startMatch(started.rounds[0].matches[0].id);
    const { randomUUID } = await import('node:crypto');
    for (const [from, to, say] of [['e2','e4',''], ['e7','e5',''], ['f1','c4',''], ['b8','c6',''], ['d1','h5',''], ['g8','f6',''], ['h5','f7','']]) {
      const decision = arena.currentDecision(match.id)!;
      arena.submit(decision.id, { clientRequestId: randomUUID(), expectedRevision: decision.revision,
        rawResponse: 'DECISION_ID: ' + decision.id + '\nACTION: ' + JSON.stringify({ type: 'move', from, to }) + (say ? '\nSAY: ' + say : '') });
    }
    console.log('DEMO: /matches/' + match.id);
  } else {
    const added = new Arena(store).seedCatalog();
    console.log('Миграции применены: ' + store.path + '. Новых моделей: ' + added);
  }
} finally { store.db.close(); }
