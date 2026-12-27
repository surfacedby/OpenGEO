import { hydrateRoot } from 'react-dom/client';
import { Tour } from './demo';

hydrateRoot(document.getElementById('demo')!, <Tour />);
