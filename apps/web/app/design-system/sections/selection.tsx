import {
  AccordionSpecimen,
  ChoiceCardSpecimen,
  FilterChipSpecimen,
  SelectionInUse,
  StepperSpecimen,
} from './selection-choices';
import {
  CheckboxSpecimen,
  RadioSpecimen,
  SegmentedSpecimen,
  SwitchSpecimen,
  TabsSpecimen,
} from './selection-controls';

export default function Selection() {
  return (
    <>
      <SegmentedSpecimen />
      <TabsSpecimen />
      <CheckboxSpecimen />
      <RadioSpecimen />
      <SwitchSpecimen />
      <FilterChipSpecimen />
      <ChoiceCardSpecimen />
      <AccordionSpecimen />
      <StepperSpecimen />
      <SelectionInUse />
    </>
  );
}
