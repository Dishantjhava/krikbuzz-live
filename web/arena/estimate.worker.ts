import { estimate, type State } from './chase';
self.onmessage = (e: MessageEvent<State>) => self.postMessage(estimate(e.data));
