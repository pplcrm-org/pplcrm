import { convertToParamMap } from '@angular/router';
import { of } from 'rxjs';

/** For a stand-in `ActivatedRoute`: an address without `?…`, so the page opens on its first tab. */
export const NO_ADDRESS_PARAMS = { queryParamMap: of(convertToParamMap({})) };
