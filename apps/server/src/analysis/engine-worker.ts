import {parentPort} from 'node:worker_threads';
import type {GameState} from '../../../../packages/core/src/game.js';
import type {EngineProfile} from '../../../../packages/shared/src/engine-profiles.js';
import {chooseDraughts} from './engine-search.js';
parentPort?.once('message',(input:{state:GameState;profile:EngineProfile;seed:string})=>{try{parentPort?.postMessage({action:chooseDraughts(input.state,input.profile,input.seed)});}catch{parentPort?.postMessage({error:true});}});
