import { parseLink } from '../shared/link'

const text = (content, style = {}) => Text({ paragraph: true, style: { fontSize: '15px', ...style } }, [content])

AppSettingsPage({
  build(props) {
    const saved = props.settingsStorage.getItem('link')
    const link = parseLink(saved)
    return View({ style: { padding: '20px' } }, [
      text(link ? `Collegato a ${link.host}` : saved ? 'Il codice non è valido: incollalo di nuovo, intero.' : "Incolla qui il codice di collegamento dell'orologio.", { fontWeight: 'bold', marginBottom: '16px' }),
      // The code holds a secret: what was typed is not shown again.
      TextInput({
        label: link ? 'Nuovo codice' : 'Codice',
        value: '',
        onChange: (value) => props.settingsStorage.setItem('link', value.trim()),
      }),
      ...(saved
        ? [Button({ label: 'Scollega', color: 'secondary', style: { marginTop: '24px' }, onClick: () => props.settingsStorage.removeItem('link') })]
        : []),
    ])
  },
})
