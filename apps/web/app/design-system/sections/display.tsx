import { DisplayCards } from './display-cards';
import { DisplayInUse } from './display-in-use';
import { DisplayLists } from './display-lists';
import { DisplayMarks } from './display-marks';

export default function Display() {
  return (
    <>
      <DisplayInUse />
      <DisplayMarks />
      <DisplayCards />
      <DisplayLists />
    </>
  );
}
