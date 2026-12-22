import { EmptySpecimens } from './patterns-empty';
import { FormSpecimens } from './patterns-forms';
import { HeaderSpecimens } from './patterns-header';
import { LinkSpecimens } from './patterns-links';
import { PageSpecimens } from './patterns-page';
import { SavingSpecimens } from './patterns-saving';
import { WizardSpecimens } from './patterns-wizard';

export default function PatternsSection() {
  return (
    <>
      <HeaderSpecimens />
      <SavingSpecimens />
      <LinkSpecimens />
      <FormSpecimens />
      <WizardSpecimens />
      <EmptySpecimens />
      <PageSpecimens />
    </>
  );
}
