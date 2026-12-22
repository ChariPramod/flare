import { TooltipProvider } from '../../../components/ds/tooltip';
import { DataFilters } from './data-filters';
import { DataLists } from './data-lists';
import { DataSecret } from './data-secret';
import { DataTables } from './data-tables';

export default function Data() {
  return (
    <TooltipProvider>
      <DataTables />
      <DataFilters />
      <DataLists />
      <DataSecret />
    </TooltipProvider>
  );
}
