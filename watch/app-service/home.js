import { answer } from '../shared/answer'

// A file for each button: which one was pressed does not depend on what the system passes on.
AppService({
  onInit() {
    answer('back_home')
  },
})
